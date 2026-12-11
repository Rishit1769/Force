"use client";
/**
 * Live agent activity: compact cards, hierarchy, execution timeline, evidence
 * stepper and project progress. Data: SSE snapshot `activity` (open runs) merged
 * over GET /api/activity (all projects, 15 s). Nothing here infers progress; every
 * stage, state and file is rendered exactly as the server observed it.
 */
import { ProjectLink } from "@/components/project-link";
import { useMemo, useState } from "react";
import { Bot, ChevronDown, ChevronRight, Clock3, Cpu, FileCode2, GitCommit, Target, Users, Workflow } from "lucide-react";

import { useApi } from "@/lib/api";
import { useStreamContext } from "@/components/stream-provider";
import { ExecutionTimeline, compact, type TimelineItem } from "@/components/charts";
import { EmptyState } from "@/components/page";
import { Mono, Panel } from "@/components/source";
import { Badge } from "@/components/ui/badge";
import { ago, duration } from "@/lib/format";
import { cn } from "@/lib/utils";
import type { ActivityKind, AgentAction, AgentStage, AgentView, Liveness, ProjectActivity, Src } from "@/lib/types";

type Tone = "neutral" | "ok" | "bad" | "warn" | "idle";

// ---------------------------------------------------------------- data

/** Live activity for open runs (SSE) merged over the full list (/api/activity, 15 s). */
export function useActivity(projectId: string | null = null): { projects: ProjectActivity[]; loaded: boolean; error: string | null } {
  const { state } = useStreamContext();
  const path = projectId === null || projectId === "" ? "/api/activity" : `/api/activity?project=${encodeURIComponent(projectId)}`;
  const full = useApi<Src<ProjectActivity[]>>(path, 15_000);
  return useMemo(() => {
    const base = full.data !== null && full.data.available ? full.data.data : [];
    const live = state.snapshot?.activity ?? [];
    const byId = new Map(base.map((project) => [project.id, project] as const));
    for (const project of live) {
      if (projectId === null || projectId === "" || project.id === projectId) byId.set(project.id, project);
    }
    const projects = [...byId.values()].sort((a, b) => {
      const open = (p: ProjectActivity): number => (p.run !== null && p.run.endedAt === null ? 1 : 0);
      if (open(a) !== open(b)) return open(b) - open(a);
      return (b.run?.startedAt ?? "").localeCompare(a.run?.startedAt ?? "");
    });
    const error = full.data !== null && !full.data.available ? full.data.reason : full.error;
    return { projects, loaded: full.data !== null || live.length > 0, error };
  }, [full.data, full.error, state.snapshot, projectId]);
}

/** Shared coarse clock (5 s) from the stream provider; no extra timers. */
export function useNow(): number {
  const { state } = useStreamContext();
  return state.now === 0 ? Date.now() : state.now;
}

export const isLive = (agent: AgentView): boolean => agent.liveness !== "finished" && agent.liveness !== "disconnected";

// ---------------------------------------------------------------- small parts

const LIVENESS: Record<Liveness, { tone: Tone; label: string; hint: string }> = {
  active: { tone: "ok", label: "Active", hint: "observable event in the last 90 s" },
  waiting: { tone: "neutral", label: "Waiting", hint: "no own events; its workers are still running" },
  idle: { tone: "idle", label: "Idle", hint: "no observable event for 90 s – 10 min; process alive" },
  initializing: { tone: "idle", label: "Awaiting First Event", hint: "waiting for the first recorded event" },
  stalled: { tone: "warn", label: "Stalled", hint: "no observable event for over 10 min; process alive" },
  disconnected: { tone: "bad", label: "Interrupted", hint: "process gone without a recorded end" },
  finished: { tone: "neutral", label: "Ended", hint: "run or worker ended (see status)" },
};

const KIND_TONE: Partial<Record<ActivityKind, Tone>> = {
  completed: "ok", failed: "bad", blocked: "bad", awaiting_verification: "warn", retrying: "warn", correcting: "warn", idle: "idle",
};

const KIND_TEXT: Record<ActivityKind, string> = {
  planning: "planning", reading_spec: "reading spec", inspecting: "inspecting", writing_brief: "writing brief",
  implementing: "implementing", editing: "editing", testing: "testing", reviewing: "reviewing",
  waiting_worker: "waiting", correcting: "correcting", committing: "committing", retrying: "retrying",
  message: "note", awaiting_verification: "awaiting verification", failed: "failed", completed: "completed",
  blocked: "blocked", idle: "idle", unknown: "command",
};

export function LivenessBadge({ value }: { value: Liveness }): React.ReactElement {
  const meta = LIVENESS[value];
  return (
    <Badge tone={meta.tone} title={meta.hint}>
      <span className={cn("size-1.5 rounded-full bg-current", value === "active" ? "live-dot" : undefined)} aria-hidden="true" />
      {meta.label}
    </Badge>
  );
}

/** One readable sentence for "what is it doing", from the classified action (raw command stays in details). */
export function activitySentence(agent: AgentView): string {
  if (agent.liveness === "finished") return agent.status;
  if (agent.liveness === "disconnected") return "Interrupted — no live process and no recorded end";
  const action = agent.current ?? agent.lastCompleted;
  if (action === null) return agent.stateLabel;
  const file = action.files.find((f) => !f.startsWith("docs/review/runs/")) ?? action.files[0];
  if (action.launchedBrief !== undefined) return `${agent.state === "waiting_worker" ? "Waiting for worker" : "Delegating"} · ${action.launchedBrief.replace(/\.md$/, "")}`;
  if (action.kind === "message") return "Reporting progress";
  return file !== undefined ? `${agent.stateLabel} · ${file}` : agent.stateLabel;
}

const STAGE_LABEL: Record<AgentStage["name"], string> = {
  assigned: "Assigned", investigation: "Investigation", implementation: "Implementation",
  testing: "Testing", review: "Review", commit: "Commit", completed: "Completed",
};

/** Lifecycle stepper. A stage is filled only when the server cites evidence for it. */
export function Stepper({ stages, compactView = false }: { stages: AgentStage[]; compactView?: boolean }): React.ReactElement {
  return (
    <ol className="flex w-full items-center" aria-label="Task lifecycle">
      {stages.map((stage, index) => (
        <li key={stage.name} className={cn("flex min-w-0 items-center", index < stages.length - 1 ? "flex-1" : undefined)}>
          <span className="flex min-w-0 flex-col items-center gap-0.5" title={stage.done ? `${STAGE_LABEL[stage.name]} — evidence: ${stage.evidence ?? "recorded"}` : `${STAGE_LABEL[stage.name]} — not observed`}>
            <span className={cn("grid size-4 place-items-center rounded-full border text-[9px] font-bold", stage.done ? "border-ok bg-ok/20 text-ok" : "border-line-2 bg-panel text-faint")}>
              {stage.done ? "✓" : index + 1}
            </span>
            {!compactView ? <span className={cn("truncate text-[10px]", stage.done ? "text-fg" : "text-faint")}>{STAGE_LABEL[stage.name]}</span> : null}
          </span>
          {index < stages.length - 1 ? <span className={cn("mx-1 h-px flex-1", stage.done && stages[index + 1].done ? "bg-ok/60" : "bg-line-2")} aria-hidden="true" /> : null}
        </li>
      ))}
    </ol>
  );
}

function Meter({ label, value, total, color = "bg-ok" }: { label: string; value: number; total: number; color?: string }): React.ReactElement {
  const pctValue = total === 0 ? 0 : Math.round((value / total) * 100);
  return (
    <div className="min-w-0">
      <div className="flex justify-between gap-2 text-2xs">
        <span className="truncate text-muted">{label}</span>
        <span className="shrink-0 font-mono text-fg">{value}/{total}<span className="text-muted"> · {pctValue}%</span></span>
      </div>
      <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-line" role="meter" aria-valuemin={0} aria-valuemax={total} aria-valuenow={value} aria-label={label}>
        <div className={cn("h-full rounded-full", color)} style={{ width: `${pctValue}%` }} />
      </div>
    </div>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }): React.ReactElement {
  return (
    <div className="min-w-0">
      <div className="text-[10px] font-medium uppercase tracking-wider text-faint">{label}</div>
      <div className="mt-0.5 min-w-0 text-xs text-fg">{children}</div>
    </div>
  );
}

function TokenStrip({ agent }: { agent: AgentView }): React.ReactElement | null {
  const t = agent.tokens;
  if (t === null) return null;
  const items: [string, number | null][] = [["in", t.input], ["cached", t.cacheRead], ["out", t.output], ["calls", t.modelCalls]];
  const shown = items.filter(([, v]) => v !== null);
  if (shown.length === 0) return null;
  return (
    <div className="flex flex-wrap gap-x-3 gap-y-0.5 text-2xs text-muted" title={t.reasoning !== null ? `${t.reasoning} reasoning tokens (part of output)` : undefined}>
      {agent.role === "worker" && <span>Session totals</span>}
      {shown.map(([k, v]) => <span key={k}><span className="font-mono text-fg">{compact(v)}</span> {k}</span>)}
    </div>
  );
}

// ---------------------------------------------------------------- agent card

export function AgentCard({ agent, now, defaultOpen = false }: { agent: AgentView; now: number; defaultOpen?: boolean }): React.ReactElement {
  const [open, setOpen] = useState(defaultOpen);
  const [objectiveOpen, setObjectiveOpen] = useState(false);
  const ended = agent.liveness === "finished";
  const RoleIcon = agent.role === "orchestrator" ? Workflow : Bot;
  return (
    <article
      className={cn(
        "flex min-w-0 flex-col gap-2.5 rounded-lg border bg-panel-2 p-3.5",
        agent.liveness === "active" ? "border-accent/35" : agent.liveness === "disconnected" || agent.state === "failed" ? "border-bad/40" : "border-line-2",
      )}
      aria-label={agent.name}
    >
      <header className="flex items-start justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2.5">
          <span className={cn("grid size-8 shrink-0 place-items-center rounded-lg", agent.role === "orchestrator" ? "bg-indigo/15 text-indigo" : "bg-cyan/15 text-cyan")}>
            <RoleIcon className="size-4" aria-hidden="true" />
          </span>
          <div className="min-w-0">
            <h3 className="truncate text-[13px] font-semibold text-fg" title={agent.name}>{agent.name}</h3>
            <p className="truncate text-2xs text-muted">
              <Mono>{agent.model ?? "model unknown"}</Mono> · {agent.provider ?? "—"} · {agent.effort ?? "Effort unknown"}{agent.effort && (agent.effortSource === "hermes-argument" ? " sent to Hermes" : " configured")}
            </p>
          </div>
        </div>
        <LivenessBadge value={agent.liveness} />
      </header>

      <div className="rounded-md border border-line bg-panel px-2.5 py-2">
        <div className="flex items-center justify-between gap-2">
          <Badge tone={KIND_TONE[agent.state] ?? "neutral"}>{agent.stateLabel}</Badge>
          <span className="text-2xs text-faint">last event {ago(agent.lastEventAt, now)}</span>
        </div>
        <p className="mt-1 text-xs text-fg" title={agent.current?.text ?? agent.lastCompleted?.text ?? undefined}>{activitySentence(agent)}</p>
      </div>

      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        <Field label={agent.role === "worker" ? "Task" : "Phase"}>
          {agent.role === "worker"
            ? agent.task !== null
              ? <span className="line-clamp-2" title={`${agent.task.id} · ${agent.task.description} (linked because ${agent.task.via})`}><Mono>{agent.task.id}</Mono> <span className="text-muted">({agent.task.state})</span></span>
              : <span className="text-muted">not identifiable from records</span>
            : agent.phase !== null ? <span className="line-clamp-2" title={agent.phase.description}><Mono>{agent.phase.id}</Mono> · {agent.phase.description}</span> : <span className="text-muted">no plan phase</span>}
        </Field>
        <Field label="Elapsed">
          <span className="inline-flex items-center gap-1"><Clock3 className="size-3 text-faint" aria-hidden="true" />{agent.startedAt === null ? "—" : duration(agent.startedAt, ended ? agent.lastEventAt : null, now)}</span>
        </Field>
      </div>

      {agent.objective !== null && agent.objective !== "" ? (
        <div className="min-w-0">
          <div className="flex items-center gap-1 text-[10px] font-medium uppercase tracking-wider text-faint"><Target className="size-3" aria-hidden="true" />Objective</div>
          <p className={cn("mt-0.5 text-xs text-fg", objectiveOpen ? undefined : "line-clamp-2")}>{agent.objective}</p>
          {agent.objective.length > 110 ? (
            <button type="button" className="text-2xs text-accent hover:underline" onClick={() => setObjectiveOpen((v) => !v)} aria-expanded={objectiveOpen}>
              {objectiveOpen ? "Show less" : "Show full objective"}
            </button>
          ) : null}
        </div>
      ) : null}

      {agent.stages !== null ? <Stepper stages={agent.stages} /> : null}

      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line pt-2">
        <TokenStrip agent={agent} />
        <button type="button" className="ml-auto flex items-center gap-1 text-2xs text-accent hover:underline" aria-expanded={open} onClick={() => setOpen((value) => !value)}>
          {open ? <ChevronDown className="size-3" aria-hidden="true" /> : <ChevronRight className="size-3" aria-hidden="true" />}
          {open ? "Hide details" : "Details"}
        </button>
      </div>
      {open ? <AgentDetails agent={agent} now={now} /> : null}
    </article>
  );
}

function ActionLine({ action, now }: { action: AgentAction; now: number }): React.ReactElement {
  return (
    <li className="flex min-w-0 items-start gap-2 py-0.5 text-2xs">
      <span className={action.status === "failed" ? "text-bad" : action.status === "running" ? "text-accent" : "text-faint"} aria-hidden="true">
        {action.status === "running" ? "▸" : action.status === "failed" ? "✕" : "✓"}
      </span>
      <span className="w-24 shrink-0 text-muted">{KIND_TEXT[action.kind]}</span>
      <span className="min-w-0 flex-1 truncate font-mono text-fg" title={action.text}>{action.text}</span>
      {action.at !== null ? <span className="shrink-0 text-faint">{ago(action.at, now)}</span> : null}
    </li>
  );
}

export function AgentDetails({ agent, now }: { agent: AgentView; now: number }): React.ReactElement {
  const done = agent.history.filter((action) => action.status === "ok" || action.status === "failed");
  const pending = agent.history.filter((action) => action.status === "running");
  return (
    <div className="space-y-3 border-t border-line pt-3">
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <Field label="Current command">{agent.current !== null ? <Mono className="break-all text-2xs">{agent.current.text}</Mono> : <span className="text-muted">none running</span>}</Field>
        <Field label="Last completed">{agent.lastCompleted !== null ? <Mono className="break-all text-2xs">{agent.lastCompleted.text}</Mono> : <span className="text-muted">—</span>}</Field>
        <Field label="Status">{agent.status}</Field>
        {agent.next !== null ? <Field label="Next (from its todo list)">{agent.next}</Field> : null}
      </div>
      {agent.role === "orchestrator" && agent.runningTasks.length > 0 ? (
        <Field label="Plan tasks marked running">
          <ul className="space-y-0.5 text-2xs">{agent.runningTasks.map((task) => <li key={task.id}><Mono>{task.id}</Mono> · {task.description}</li>)}</ul>
        </Field>
      ) : null}
      {agent.task !== null ? <Field label="Task"><span className="text-2xs"><Mono>{agent.task.id}</Mono> · {agent.task.description} <span className="text-muted">— linked because {agent.task.via}</span></span></Field> : null}
      {agent.stages !== null ? (
        <Field label="Stage evidence">
          <ul className="text-2xs">
            {agent.stages.map((stage) => (
              <li key={stage.name} className="flex gap-2">
                <span className={stage.done ? "text-ok" : "text-faint"}>{stage.done ? "✓" : "·"}</span>
                <span className="w-24 shrink-0 text-muted">{STAGE_LABEL[stage.name]}</span>
                <span className="min-w-0 truncate font-mono text-fg" title={stage.evidence ?? undefined}>{stage.evidence ?? "not observed"}</span>
              </li>
            ))}
          </ul>
        </Field>
      ) : null}
      {agent.files.length > 0 ? (
        <Field label={`Files (${agent.files.length})`}>
          <div className="flex flex-wrap gap-1">
            {agent.files.map((file) => (
              <span key={file} className="inline-flex max-w-full items-center gap-1 truncate rounded border border-line-2 bg-panel px-1.5 py-0.5 font-mono text-2xs" title={file}>
                <FileCode2 className="size-3 shrink-0 text-faint" aria-hidden="true" />{file}
              </span>
            ))}
          </div>
        </Field>
      ) : null}
      {pending.length > 0 ? <Field label={`In progress (${pending.length})`}><ul>{pending.map((a, i) => <ActionLine key={i} action={a} now={now} />)}</ul></Field> : null}
      <Field label={`Execution history (latest ${Math.min(done.length, 30)} of ${done.length})`}>
        {done.length === 0 ? <span className="text-2xs text-muted">none observed</span> : <ul className="max-h-60 overflow-y-auto">{done.slice(-30).reverse().map((a, i) => <ActionLine key={i} action={a} now={now} />)}</ul>}
      </Field>
      {agent.verification.length > 0 ? (
        <Field label="Latest FORCE verifications">
          <ul className="text-2xs">{agent.verification.map((v, i) => <li key={i} className="flex gap-2"><span className={v.passed ? "text-ok" : "text-bad"}>{v.passed ? "pass" : "fail"}</span><Mono className="truncate">{v.command}</Mono><span className="text-faint">{ago(v.at, now)}</span></li>)}</ul>
        </Field>
      ) : null}
      {agent.report !== null ? (
        <details>
          <summary className="cursor-pointer text-2xs text-accent">Full worker report</summary>
          <pre className="mt-1 max-h-64 overflow-auto whitespace-pre-wrap rounded-md bg-panel p-2 font-mono text-2xs text-fg">{agent.report}</pre>
        </details>
      ) : null}
      <div className="grid grid-cols-1 gap-2 text-2xs text-muted sm:grid-cols-2">
        {agent.sessionId !== null ? <span>Session <Mono>{agent.sessionId}</Mono></span> : null}
        {agent.brief !== null ? <span className="truncate" title={`${agent.brief}${agent.output ? ` → ${agent.output}` : ""}`}>Brief <Mono>{agent.brief.split("/").pop()}</Mono>{agent.output !== null ? <> → <Mono>{agent.output.split("/").pop()}</Mono></> : null}</span> : null}
        {agent.role === "worker" ? <>
          <span>Configured effort {agent.configuredEffort ?? "Unknown"}</span>
          <span>Effort passed to Hermes {agent.effortSource === "hermes-argument" ? agent.effort : "Unknown"}</span>
        </> : <span>Configured effort {agent.effort ?? "Unknown"}</span>}
        {agent.startedAt !== null ? <span>Started {new Date(agent.startedAt).toLocaleString()}</span> : null}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- hierarchy, timeline, project

/** Horizontal timeline of the orchestrator and its workers (parallel bars overlap in time). */
export function ProjectTimeline({ project, now }: { project: ProjectActivity; now: number }): React.ReactElement | null {
  const items: TimelineItem[] = [];
  const o = project.orchestrator;
  if (o?.startedAt) items.push({ id: o.id, lane: "orchestrator", label: o.name, start: Date.parse(o.startedAt), end: o.liveness === "finished" || o.liveness === "disconnected" ? (o.endedAt || o.lastEventAt ? Date.parse((o.endedAt ?? o.lastEventAt)!) : Date.parse(o.startedAt)) : null, tone: "indigo" });
  for (const w of project.workers) {
    if (w.startedAt === null) continue;
    const ended = !isLive(w);
    items.push({
      id: w.id, lane: w.name.replace("DeepSeek worker · ", ""), label: `${w.name} · ${w.stateLabel}`,
      start: Date.parse(w.startedAt), end: ended ? (w.endedAt || w.lastEventAt ? Date.parse((w.endedAt ?? w.lastEventAt)!) : Date.parse(w.startedAt)) : null,
      tone: w.state === "failed" ? "bad" : w.liveness === "disconnected" ? "warn" : w.state === "completed" ? "ok" : ended ? "idle" : "cyan",
      detail: w.task?.id,
    });
  }
  if (items.length === 0) return null;
  const from = Math.min(...items.map((i) => i.start));
  return <ExecutionTimeline items={items} from={from} to={now} now={now} />;
}

/** Project → orchestrator → workers. Active workers first; history collapsed. */
export function Hierarchy({ project, now }: { project: ProjectActivity; now: number }): React.ReactElement {
  const orchestrator = project.orchestrator;
  const active = project.workers.filter(isLive);
  const history = project.workers.filter((w) => !isLive(w));
  const failed = history.filter((w) => w.state === "failed").length;
  const interrupted = history.filter((w) => w.liveness === "disconnected").length;
  return (
    <div className="space-y-3">
      {orchestrator !== null ? <AgentCard agent={orchestrator} now={now} /> : <EmptyState title="No orchestrator run recorded" />}
      <div className="ml-4 space-y-3 border-l border-line-2 pl-4">
        <div className="flex items-center gap-1.5 text-2xs text-muted">
          <Users className="size-3.5" aria-hidden="true" />
          {active.length > 1 ? <span className="text-cyan">{active.length} workers running in parallel</span> : active.length === 1 ? "1 worker running" : "No worker running"}
        </div>
        {active.length > 0 ? (
          <div className="grid grid-cols-1 gap-3 2xl:grid-cols-2">{active.map((w) => <AgentCard key={w.id} agent={w} now={now} />)}</div>
        ) : null}
        {history.length > 0 ? (
          <details className="group">
            <summary className="cursor-pointer text-2xs text-muted">
              Worker history ({history.length}{failed > 0 ? ` · ${failed} failed` : ""}{interrupted > 0 ? ` · ${interrupted} interrupted` : ""})
            </summary>
            <div className="mt-2 grid grid-cols-1 gap-3 2xl:grid-cols-2">{history.map((w) => <AgentCard key={w.id} agent={w} now={now} />)}</div>
          </details>
        ) : null}
      </div>
    </div>
  );
}

const TASK_TONE: Record<string, Tone> = { verified: "ok", running: "neutral", blocked: "bad", pending: "idle" };

export function ProjectProgress({ project, now }: { project: ProjectActivity; now: number }): React.ReactElement {
  const plan = project.plan;
  const tasks = plan?.phases.flatMap((phase) => phase.tasks.map((task) => ({ ...task, phase: phase.id }))) ?? [];
  const running = tasks.filter((t) => t.state === "running");
  const blockers = [...(plan?.blockers ?? []), ...(project.blockReason !== null && project.state === "blocked" ? [project.blockReason] : [])];
  return (
    <div className="space-y-3">
      {plan === null ? <p className="text-2xs text-muted">{project.planIssue ?? "No implementation plan."}</p> : (
        <>
          <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
            <Field label="Current phase">{plan.currentPhase === null ? "—" : <span><Mono>{plan.currentPhase.id}</Mono> · {plan.currentPhase.description}</span>}</Field>
            <Meter label="Plan tasks verified" value={plan.tasksVerified} total={plan.tasksTotal} />
            <Meter label="Requirements covered" value={plan.requirementsCovered} total={plan.requirementsTotal} color="bg-accent" />
          </div>
          <div className="flex gap-0.5" aria-label="Phases">
            {plan.phases.map((phase) => {
              const verified = phase.tasks.filter((t) => t.state === "verified").length;
              return (
                <div key={phase.id} className="min-w-0 flex-1" title={`${phase.id} · ${phase.description} · ${phase.state} · ${verified}/${phase.tasks.length} tasks verified`}>
                  <div className={cn("h-1.5 rounded-full", phase.state === "verified" ? "bg-ok" : phase.state === "running" ? "bg-accent" : phase.state === "blocked" ? "bg-bad" : "bg-line-2")} />
                  <div className={cn("mt-1 truncate text-center text-[10px]", phase.state === "running" ? "text-fg" : "text-faint")}>{phase.id}</div>
                </div>
              );
            })}
          </div>
        </>
      )}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
        <Field label={`Tasks in progress (${running.length})`}>
          {running.length === 0 ? <span className="text-2xs text-muted">none marked running</span> : (
            <ul className="space-y-0.5 text-2xs">{running.map((t) => <li key={t.id} className="truncate" title={t.description}><Mono>{t.id}</Mono> · {t.description}</li>)}</ul>
          )}
          {plan !== null ? (
            <div className="mt-1.5 flex flex-wrap gap-1">
              {(["verified", "running", "pending", "blocked"] as const).map((state) => {
                const count = tasks.filter((t) => t.state === state).length;
                return count === 0 ? null : <Badge key={state} tone={TASK_TONE[state]}>{count} {state}</Badge>;
              })}
            </div>
          ) : null}
        </Field>
        <Field label="Latest verification">
          {project.verifications.length === 0 ? <span className="text-2xs text-muted">no FORCE verifications recorded</span> : (
            <ul className="space-y-0.5 text-2xs">
              {project.verifications.slice(0, 4).map((v, i) => (
                <li key={i} className="flex min-w-0 gap-2"><span className={v.passed ? "text-ok" : "text-bad"}>{v.passed ? "pass" : "fail"}</span><span className="min-w-0 truncate font-mono" title={v.command}>{v.command}</span><span className="shrink-0 text-faint">{ago(v.at, now)}</span></li>
              ))}
            </ul>
          )}
        </Field>
        <Field label="Recent commits">
          {project.commits.length === 0 ? <span className="text-2xs text-muted">none</span> : (
            <ul className="space-y-0.5 text-2xs">
              {project.commits.slice(0, 4).map((c) => (
                <li key={c.hash} className="flex min-w-0 gap-1.5"><GitCommit className="mt-0.5 size-3 shrink-0 text-faint" aria-hidden="true" /><span className="min-w-0 truncate" title={c.subject}>{c.subject}</span><span className="shrink-0 text-faint">{ago(c.date, now)}</span></li>
              ))}
            </ul>
          )}
        </Field>
      </div>
      {blockers.length > 0 || (plan?.ambiguities.length ?? 0) > 0 ? (
        <Field label="Blockers">
          <ul className="list-inside list-disc text-2xs text-bad">
            {blockers.map((b, i) => <li key={`b${i}`}>{b}</li>)}
            {(plan?.ambiguities ?? []).map((a, i) => <li key={`a${i}`} className="text-warn">ambiguity: {a}</li>)}
          </ul>
        </Field>
      ) : null}
    </div>
  );
}

/** Full project block (Overview): progress, timeline, hierarchy, optional raw log. */
export function ProjectActivityPanel({ project, now }: { project: ProjectActivity; now: number }): React.ReactElement {
  const open = project.run !== null && project.run.endedAt === null;
  return (
    <Panel
      title={<ProjectLink id={project.id}>{project.name}</ProjectLink>}
      description={open ? `${project.run?.orchestrator} run ${project.run?.id} · started ${ago(project.run?.startedAt, now)}` : project.run !== null ? `last run ended ${ago(project.run.endedAt, now)} (${project.run.endState ?? "unknown"})` : "no runs yet"}
      actions={open ? <Badge tone="ok"><span className="size-1.5 rounded-full bg-current live-dot" aria-hidden="true" />Live</Badge> : <Badge tone="idle">History</Badge>}
    >
      <div className="space-y-4">
        <ProjectProgress project={project} now={now} />
        <div>
          <div className="mb-1.5 flex items-center gap-1.5 text-[10px] font-medium uppercase tracking-wider text-faint"><Cpu className="size-3" aria-hidden="true" />Execution timeline</div>
          <ProjectTimeline project={project} now={now} />
        </div>
        <Hierarchy project={project} now={now} />
        <RawEvents project={project} />
      </div>
    </Panel>
  );
}

/** Optional raw view: the orchestrator's normalised action list, newest first. */
export function RawEvents({ project }: { project: ProjectActivity }): React.ReactElement | null {
  const history = project.orchestrator?.history ?? [];
  if (history.length === 0) return null;
  return (
    <details>
      <summary className="cursor-pointer text-2xs text-muted">Raw orchestrator action log ({history.length} latest)</summary>
      <ol className="mt-1 max-h-64 overflow-auto rounded-md border border-line bg-panel p-2">
        {[...history].reverse().map((action, index) => (
          <li key={index} className="flex gap-2 font-mono text-2xs">
            <span className={action.status === "failed" ? "text-bad" : "text-faint"}>{action.status === "running" ? "▸" : action.status === "failed" ? "✕" : "✓"}</span>
            <span className="w-24 shrink-0 text-muted">{KIND_TEXT[action.kind]}</span>
            <span className="min-w-0 truncate text-fg" title={action.text}>{action.text}</span>
          </li>
        ))}
      </ol>
    </details>
  );
}

/** Orchestrators page: one card per project's latest orchestrator run, open runs first. */
export function OrchestratorCards({ projectId }: { projectId: string | null }): React.ReactElement {
  const activity = useActivity(projectId);
  const now = useNow();
  const agents = activity.projects.flatMap((project) => (project.orchestrator === null ? [] : [{ project, agent: project.orchestrator }]));
  return (
    <Panel title="Live orchestrators" description="Latest run per project, classified deterministically from its recorded events." unavailable={activity.error ?? undefined} isEmpty={activity.loaded && agents.length === 0} empty="No orchestrator runs recorded.">
      <div className="grid grid-cols-1 gap-3 xl:grid-cols-2">
        {agents.map(({ project, agent }) => (
          <div key={agent.id} className="min-w-0 space-y-1.5">
            <AgentCard agent={agent} now={now} />
            <p className="pl-1 text-2xs text-muted">{project.workers.filter(isLive).length} running · {project.workers.length} launched in this run</p>
          </div>
        ))}
      </div>
    </Panel>
  );
}

/** Workers page: active worker cards per project with a timeline; history collapsed. */
export function WorkerCards({ projectId }: { projectId: string | null }): React.ReactElement {
  const activity = useActivity(projectId);
  const now = useNow();
  const groups = activity.projects.filter((project) => project.workers.length > 0);
  return (
    <Panel title="Live workers" description="Workers launched by each project's latest run. Task links and stages appear only with recorded evidence." unavailable={activity.error ?? undefined} isEmpty={activity.loaded && groups.length === 0} empty="No worker launched by the latest run of any project.">
      <div className="space-y-5">
        {groups.map((project) => {
          const active = project.workers.filter(isLive);
          const history = project.workers.filter((w) => !isLive(w));
          return (
            <section key={project.id} aria-label={`${project.name} workers`} className="space-y-3">
              <div className="flex flex-wrap items-center gap-2 text-2xs text-muted">
                <span className="text-xs font-semibold"><ProjectLink id={project.id}>{project.name}</ProjectLink></span>
                <span>parent: {project.orchestrator?.name ?? "—"}</span>
                {active.length > 1 ? <Badge tone="neutral">{active.length} in parallel</Badge> : null}
              </div>
              <ProjectTimeline project={project} now={now} />
              {active.length > 0 ? <div className="grid grid-cols-1 gap-3 xl:grid-cols-2">{active.map((w) => <AgentCard key={w.id} agent={w} now={now} />)}</div> : <p className="text-2xs text-muted">No worker running.</p>}
              {history.length > 0 ? (
                <details>
                  <summary className="cursor-pointer text-2xs text-muted">Completed, failed and interrupted ({history.length})</summary>
                  <div className="mt-2 grid grid-cols-1 gap-3 xl:grid-cols-2">{history.map((w) => <AgentCard key={w.id} agent={w} now={now} />)}</div>
                </details>
              ) : null}
            </section>
          );
        })}
      </div>
    </Panel>
  );
}
