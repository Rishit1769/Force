"use client";
/**
 * Live agent activity: cards, hierarchy, evidence stepper and project progress.
 * Data comes from the SSE snapshot (`activity`, projects with an open run) and
 * GET /api/activity (all projects, polled slowly). Nothing here infers progress:
 * every stage, state and file is rendered exactly as the server observed it.
 */
import { useMemo, useState } from "react";
import { ChevronDown, ChevronRight, GitCommit, Users } from "lucide-react";

import { useApi } from "@/lib/api";
import { useStreamContext } from "@/components/stream-provider";
import { Mono, Panel } from "@/components/source";
import { Badge } from "@/components/ui/badge";
import { ago, duration, num } from "@/lib/format";
import type {
  ActivityKind,
  AgentAction,
  AgentStage,
  AgentView,
  Liveness,
  ProjectActivity,
  Src,
} from "@/lib/types";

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

// ---------------------------------------------------------------- small parts

const LIVENESS: Record<Liveness, { tone: Tone; label: string; hint: string }> = {
  active: { tone: "ok", label: "active", hint: "observable event in the last 90 s" },
  waiting: { tone: "neutral", label: "waiting", hint: "no own events; its workers are still running" },
  idle: { tone: "idle", label: "idle", hint: "no observable event for 90 s – 10 min; process alive" },
  stalled: { tone: "warn", label: "stalled", hint: "no observable event for over 10 min; process alive" },
  disconnected: { tone: "bad", label: "disconnected", hint: "process gone without a recorded end (interrupted)" },
  finished: { tone: "neutral", label: "finished", hint: "run or worker ended (see status)" },
};

const KIND_TONE: Partial<Record<ActivityKind, Tone>> = {
  completed: "ok",
  failed: "bad",
  blocked: "bad",
  awaiting_verification: "warn",
  retrying: "warn",
  correcting: "warn",
  idle: "idle",
};

export function LivenessBadge({ value }: { value: Liveness }): React.ReactElement {
  const meta = LIVENESS[value];
  return (
    <Badge tone={meta.tone} title={meta.hint}>
      <span className={value === "active" ? "live-dot" : undefined} aria-hidden="true">●</span>
      {meta.label}
    </Badge>
  );
}

function KindBadge({ agent }: { agent: AgentView }): React.ReactElement {
  return <Badge tone={KIND_TONE[agent.state] ?? "neutral"}>{agent.stateLabel}</Badge>;
}

function statusGlyph(status: AgentAction["status"]): string {
  return status === "running" ? "▸" : status === "failed" ? "✕" : status === "ok" ? "✓" : "·";
}

function ActionLine({ action, now }: { action: AgentAction; now: number }): React.ReactElement {
  return (
    <li className="flex min-w-0 items-start gap-2 py-0.5 text-2xs">
      <span className={action.status === "failed" ? "text-bad" : action.status === "running" ? "text-accent" : "text-muted"} aria-hidden="true">
        {statusGlyph(action.status)}
      </span>
      <span className="w-28 shrink-0 text-muted">{KIND_TEXT[action.kind]}</span>
      <span className="min-w-0 flex-1 truncate font-mono text-fg" title={action.text}>{action.text}</span>
      {action.at !== null ? <span className="shrink-0 text-muted">{ago(action.at, now)}</span> : null}
    </li>
  );
}

const KIND_TEXT: Record<ActivityKind, string> = {
  planning: "planning", reading_spec: "reading spec", inspecting: "inspecting", writing_brief: "writing brief",
  implementing: "implementing", editing: "editing", testing: "testing", reviewing: "reviewing",
  waiting_worker: "waiting", correcting: "correcting", committing: "committing", retrying: "retrying",
  message: "note", awaiting_verification: "awaiting verification", failed: "failed", completed: "completed",
  blocked: "blocked", idle: "idle", unknown: "command",
};

const STAGE_LABEL: Record<AgentStage["name"], string> = {
  assigned: "Assigned", investigation: "Investigation", implementation: "Implementation",
  testing: "Testing", review: "Review", commit: "Commit", completed: "Completed",
};

/** Lifecycle stepper. A stage is filled only when the server cites evidence for it. */
export function Stepper({ stages }: { stages: AgentStage[] }): React.ReactElement {
  return (
    <ol className="flex flex-wrap items-center gap-y-1 text-2xs" aria-label="Task lifecycle">
      {stages.map((stage, index) => (
        <li key={stage.name} className="flex items-center">
          <span
            className={
              "rounded border px-1.5 py-0.5 " +
              (stage.done ? "border-ok/40 bg-ok/12 text-ok" : "border-line-2 bg-panel text-muted")
            }
            title={stage.done ? `Evidence: ${stage.evidence ?? "recorded"}` : "Not observed"}
          >
            {stage.done ? "✓ " : ""}{STAGE_LABEL[stage.name]}
          </span>
          {index < stages.length - 1 ? <span className="px-1 text-line-2" aria-hidden="true">→</span> : null}
        </li>
      ))}
    </ol>
  );
}

function Meter({ label, value, total }: { label: string; value: number; total: number }): React.ReactElement {
  const pct = total === 0 ? 0 : Math.round((value / total) * 100);
  return (
    <div className="min-w-0">
      <div className="flex justify-between text-2xs text-muted">
        <span>{label}</span>
        <span className="font-mono text-fg">{value}/{total}{total > 0 ? ` · ${pct}%` : ""}</span>
      </div>
      <div className="mt-1 h-1.5 overflow-hidden rounded bg-line" role="meter" aria-valuemin={0} aria-valuemax={total} aria-valuenow={value} aria-label={label}>
        <div className="h-full bg-ok/70" style={{ width: `${pct}%` }} />
      </div>
    </div>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }): React.ReactElement {
  return (
    <div className="min-w-0">
      <div className="text-2xs uppercase tracking-wide text-muted">{label}</div>
      <div className="min-w-0 text-xs text-fg">{children}</div>
    </div>
  );
}

function tokenText(agent: AgentView): string | null {
  const t = agent.tokens;
  if (t === null) return null;
  const parts: string[] = [];
  if (t.input !== null) parts.push(`${num(t.input)} in`);
  if (t.output !== null) parts.push(`${num(t.output)} out`);
  if (t.cacheRead !== null) parts.push(`${num(t.cacheRead)} cached`);
  if (t.reasoning !== null) parts.push(`${num(t.reasoning)} reasoning`);
  if (t.modelCalls !== null) parts.push(`${num(t.modelCalls)} model calls`);
  if (t.toolCalls !== null) parts.push(`${num(t.toolCalls)} tool calls`);
  return parts.length === 0 ? null : parts.join(" · ");
}

// ---------------------------------------------------------------- agent card

export function AgentCard({ agent, now, defaultOpen = false }: { agent: AgentView; now: number; defaultOpen?: boolean }): React.ReactElement {
  const [open, setOpen] = useState(defaultOpen);
  const tokens = tokenText(agent);
  const ended = agent.liveness === "finished";
  const doing = agent.current ?? (ended ? null : agent.lastCompleted);
  return (
    <article
      className={
        "min-w-0 rounded-md border bg-panel-2 p-3 " +
        (agent.liveness === "active" ? "border-accent/40" : agent.liveness === "disconnected" || agent.state === "failed" ? "border-bad/40" : "border-line-2")
      }
      aria-label={agent.name}
    >
      <header className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="flex items-center gap-1.5">
            <Badge tone="neutral">{agent.role === "orchestrator" ? "orchestrator" : "worker"}</Badge>
            <h3 className="truncate text-sm font-semibold text-fg" title={agent.name}>{agent.name}</h3>
          </div>
          <div className="mt-0.5 text-2xs text-muted">
            <Mono>{agent.model ?? "model unknown"}</Mono> · {agent.provider ?? "provider unknown"} · effort {agent.effort ?? "—"}
            <span title={agent.effortSource === "configured" ? "Value FORCE passes at launch; the runtime does not report the applied effort" : "Reported by the runtime"}>
              {agent.effortSource === "configured" ? " (configured)" : " (reported)"}
            </span>
            {" · "}{agent.projectName}
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <KindBadge agent={agent} />
          <LivenessBadge value={agent.liveness} />
        </div>
      </header>

      <div className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-2">
        <Field label={agent.role === "worker" ? "Task" : "Phase"}>
          {agent.role === "worker"
            ? agent.task !== null
              ? <span title={`Linked because ${agent.task.via}`}><Mono>{agent.task.id}</Mono> · {agent.task.description} <span className="text-muted">({agent.task.state})</span></span>
              : <span className="text-muted">not identifiable from records</span>
            : agent.phase !== null ? <span><Mono>{agent.phase.id}</Mono> · {agent.phase.description}</span> : <span className="text-muted">no plan phase</span>}
        </Field>
        <Field label="Objective">
          {agent.objective !== null && agent.objective !== "" ? <span className="line-clamp-2">{agent.objective}</span> : <span className="text-muted">not recorded</span>}
        </Field>
      </div>

      <div className="mt-2 rounded border border-line bg-panel px-2 py-1.5">
        <div className="flex flex-wrap items-baseline justify-between gap-2 text-2xs text-muted">
          <span>{agent.current !== null ? "Now" : ended ? "Final status" : "Latest observed action"}</span>
          <span>last event {ago(agent.lastEventAt, now)}</span>
        </div>
        {ended && agent.current === null ? (
          <p className="text-xs text-fg">{agent.status}</p>
        ) : doing !== null ? (
          <p className="truncate font-mono text-xs text-fg" title={doing.text}>{doing.text}</p>
        ) : (
          <p className="text-xs text-muted">No action observed yet.</p>
        )}
      </div>

      <dl className="mt-2 grid grid-cols-1 gap-x-4 gap-y-1 text-2xs sm:grid-cols-2">
        <div className="flex gap-2"><dt className="text-muted">Started</dt><dd className="text-fg">{agent.startedAt === null ? "—" : `${ago(agent.startedAt, now)} · ${duration(agent.startedAt, ended ? agent.lastEventAt : null, now)}`}</dd></div>
        <div className="flex min-w-0 gap-2"><dt className="text-muted">Status</dt><dd className="truncate text-fg" title={agent.status}>{agent.status}</dd></div>
        <div className="flex min-w-0 gap-2 sm:col-span-2"><dt className="shrink-0 text-muted">Last completed</dt><dd className="truncate font-mono text-fg" title={agent.lastCompleted?.text}>{agent.lastCompleted?.text ?? "—"}</dd></div>
        {agent.next !== null ? <div className="flex min-w-0 gap-2 sm:col-span-2"><dt className="shrink-0 text-muted">Next (from its todo list)</dt><dd className="truncate text-fg">{agent.next}</dd></div> : null}
        {tokens !== null ? <div className="flex min-w-0 gap-2 sm:col-span-2"><dt className="shrink-0 text-muted">Usage</dt><dd className="truncate text-fg">{tokens}</dd></div> : null}
      </dl>

      {agent.files.length > 0 ? (
        <div className="mt-2 flex flex-wrap gap-1" aria-label="Files">
          {agent.files.slice(0, 6).map((file) => (
            <span key={file} className="max-w-full truncate rounded border border-line-2 bg-panel px-1.5 py-0.5 font-mono text-2xs text-fg" title={file}>{file}</span>
          ))}
          {agent.files.length > 6 ? <span className="text-2xs text-muted">+{agent.files.length - 6} more</span> : null}
        </div>
      ) : null}

      {agent.stages !== null ? <div className="mt-2"><Stepper stages={agent.stages} /></div> : null}

      <button
        type="button"
        className="mt-2 flex items-center gap-1 text-2xs text-accent hover:underline"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
      >
        {open ? <ChevronDown className="size-3" /> : <ChevronRight className="size-3" />}
        {open ? "Hide details" : "Details: task, actions, files, verification, history"}
      </button>
      {open ? <AgentDetails agent={agent} now={now} /> : null}
    </article>
  );
}

function AgentDetails({ agent, now }: { agent: AgentView; now: number }): React.ReactElement {
  const done = agent.history.filter((action) => action.status === "ok" || action.status === "failed");
  const pending = agent.history.filter((action) => action.status === "running");
  return (
    <div className="mt-2 space-y-2 border-t border-line pt-2">
      {agent.role === "orchestrator" && agent.runningTasks.length > 0 ? (
        <Field label="Plan tasks marked running">
          <ul className="list-inside list-disc text-2xs">
            {agent.runningTasks.map((task) => <li key={task.id}><Mono>{task.id}</Mono> · {task.description}</li>)}
          </ul>
        </Field>
      ) : null}
      {agent.task !== null ? <Field label="Task link"><span className="text-2xs text-muted">{agent.task.via}</span></Field> : null}
      {agent.brief !== null ? <Field label="Brief / output"><Mono className="text-2xs">{agent.brief}{agent.output !== null ? ` → ${agent.output}` : ""}</Mono></Field> : null}
      {agent.stages !== null ? (
        <Field label="Stage evidence">
          <ul className="text-2xs">
            {agent.stages.map((stage) => (
              <li key={stage.name} className="flex gap-2">
                <span className={stage.done ? "text-ok" : "text-muted"}>{stage.done ? "✓" : "·"}</span>
                <span className="w-24 shrink-0 text-muted">{STAGE_LABEL[stage.name]}</span>
                <span className="min-w-0 truncate font-mono text-fg" title={stage.evidence ?? undefined}>{stage.evidence ?? "not observed"}</span>
              </li>
            ))}
          </ul>
        </Field>
      ) : null}
      <Field label={`In progress (${pending.length})`}>
        {pending.length === 0 ? <span className="text-2xs text-muted">none observed</span> : <ul>{pending.map((a, i) => <ActionLine key={i} action={a} now={now} />)}</ul>}
      </Field>
      <Field label={`Completed actions (latest ${Math.min(done.length, 25)} of ${done.length})`}>
        {done.length === 0 ? <span className="text-2xs text-muted">none observed</span> : <ul>{done.slice(-25).reverse().map((a, i) => <ActionLine key={i} action={a} now={now} />)}</ul>}
      </Field>
      {agent.files.length > 0 ? (
        <Field label={`Affected files (${agent.files.length})`}>
          <ul className="text-2xs">{agent.files.map((file) => <li key={file}><Mono>{file}</Mono></li>)}</ul>
        </Field>
      ) : null}
      {agent.verification.length > 0 ? (
        <Field label="Latest FORCE verifications">
          <ul className="text-2xs">
            {agent.verification.map((v, i) => (
              <li key={i} className="flex gap-2"><span className={v.passed ? "text-ok" : "text-bad"}>{v.passed ? "pass" : "fail"}</span><Mono className="truncate">{v.command}</Mono><span className="text-muted">{ago(v.at, now)}</span></li>
            ))}
          </ul>
        </Field>
      ) : null}
      {agent.report !== null ? (
        <Field label="Final worker report">
          <pre className="max-h-48 overflow-auto whitespace-pre-wrap rounded bg-panel p-2 font-mono text-2xs text-fg">{agent.report}</pre>
        </Field>
      ) : null}
      {agent.sessionId !== null ? <Field label="Session"><Mono className="text-2xs">{agent.sessionId}</Mono></Field> : null}
    </div>
  );
}

// ---------------------------------------------------------------- hierarchy + project

/** Project → orchestrator → workers. Workers that are live at the same time are marked parallel. */
export function Hierarchy({ project, now }: { project: ProjectActivity; now: number }): React.ReactElement {
  const orchestrator = project.orchestrator;
  const liveWorkers = project.workers.filter((w) => w.liveness !== "finished" && w.liveness !== "disconnected");
  const finished = project.workers.filter((w) => !liveWorkers.includes(w));
  return (
    <div className="space-y-2">
      {orchestrator !== null ? <AgentCard agent={orchestrator} now={now} /> : <p className="text-2xs text-muted">No orchestrator run recorded for this project.</p>}
      {project.workers.length > 0 ? (
        <div className="ml-3 space-y-2 border-l border-line-2 pl-3">
          {liveWorkers.length > 0 ? (
            <section aria-label="Running workers">
              <div className="mb-1 flex items-center gap-1.5 text-2xs text-muted">
                <Users className="size-3" aria-hidden="true" />
                {liveWorkers.length > 1 ? <span className="text-accent">{liveWorkers.length} workers running in parallel</span> : "1 worker running"}
              </div>
              <div className={liveWorkers.length > 1 ? "grid grid-cols-1 gap-2 xl:grid-cols-2" : ""}>
                {liveWorkers.map((worker) => <AgentCard key={worker.id} agent={worker} now={now} />)}
              </div>
            </section>
          ) : null}
          {finished.length > 0 ? (
            <details>
              <summary className="cursor-pointer text-2xs text-muted">Finished or interrupted workers in this run ({finished.length}{finished.some((w) => w.liveness === "disconnected") ? ` · ${finished.filter((w) => w.liveness === "disconnected").length} interrupted` : ""})</summary>
              <div className="mt-2 grid grid-cols-1 gap-2 xl:grid-cols-2">
                {finished.map((worker) => <AgentCard key={worker.id} agent={worker} now={now} />)}
              </div>
            </details>
          ) : null}
        </div>
      ) : orchestrator !== null ? (
        <p className="ml-3 border-l border-line-2 pl-3 text-2xs text-muted">No DeepSeek worker launched in this run yet.</p>
      ) : null}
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
      {plan === null ? (
        <p className="text-2xs text-muted">{project.planIssue ?? "No implementation plan."}</p>
      ) : (
        <>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <Field label="Current phase">
              {plan.currentPhase === null ? "—" : <span><Mono>{plan.currentPhase.id}</Mono> · {plan.currentPhase.description}</span>}
            </Field>
            <Meter label="Plan tasks verified" value={plan.tasksVerified} total={plan.tasksTotal} />
            <Meter label="Requirements covered by verified tasks" value={plan.requirementsCovered} total={plan.requirementsTotal} />
          </div>
          <div className="flex flex-wrap gap-1" aria-label="Phases">
            {plan.phases.map((phase) => {
              const verified = phase.tasks.filter((t) => t.state === "verified").length;
              return (
                <span
                  key={phase.id}
                  className={
                    "rounded border px-1.5 py-0.5 text-2xs " +
                    (phase.state === "verified" ? "border-ok/40 bg-ok/12 text-ok" : phase.state === "running" ? "border-accent/50 bg-accent/10 text-fg" : phase.state === "blocked" ? "border-bad/40 bg-bad/12 text-bad" : "border-line-2 text-muted")
                  }
                  title={`${phase.description} · ${phase.state} · ${verified}/${phase.tasks.length} tasks verified`}
                >
                  {phase.id} {verified}/{phase.tasks.length}
                </span>
              );
            })}
          </div>
        </>
      )}

      <div className="grid grid-cols-1 gap-3 lg:grid-cols-3">
        <Field label={`Tasks in progress (${running.length})`}>
          {running.length === 0 ? <span className="text-2xs text-muted">none marked running</span> : (
            <ul className="text-2xs">{running.map((t) => <li key={t.id} className="truncate"><Mono>{t.id}</Mono> · {t.description}</li>)}</ul>
          )}
          {plan !== null ? (
            <div className="mt-1 flex flex-wrap gap-1 text-2xs">
              {(["verified", "running", "pending", "blocked"] as const).map((state) => {
                const count = tasks.filter((t) => t.state === state).length;
                return count === 0 ? null : <Badge key={state} tone={TASK_TONE[state]}>{count} {state}</Badge>;
              })}
            </div>
          ) : null}
        </Field>
        <Field label="Latest verification results">
          {project.verifications.length === 0 ? <span className="text-2xs text-muted">no FORCE verifications recorded</span> : (
            <ul className="text-2xs">
              {project.verifications.slice(0, 4).map((v, i) => (
                <li key={i} className="flex min-w-0 gap-2"><span className={v.passed ? "text-ok" : "text-bad"}>{v.passed ? "pass" : "fail"}</span><span className="min-w-0 truncate font-mono" title={v.command}>{v.command}</span><span className="shrink-0 text-muted">{ago(v.at, now)}</span></li>
              ))}
            </ul>
          )}
        </Field>
        <Field label="Recent commits">
          {project.commits.length === 0 ? <span className="text-2xs text-muted">none</span> : (
            <ul className="text-2xs">
              {project.commits.slice(0, 4).map((c) => (
                <li key={c.hash} className="flex min-w-0 gap-1.5"><GitCommit className="mt-0.5 size-3 shrink-0 text-muted" aria-hidden="true" /><Mono className="shrink-0 text-muted">{c.hash.slice(0, 7)}</Mono><span className="min-w-0 truncate" title={c.subject}>{c.subject}</span><span className="shrink-0 text-muted">{ago(c.date, now)}</span></li>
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

/** Full project block for the Overview page. */
export function ProjectActivityPanel({ project, now }: { project: ProjectActivity; now: number }): React.ReactElement {
  const open = project.run !== null && project.run.endedAt === null;
  return (
    <Panel
      title={`${project.name} · ${project.state}`}
      description={open ? `run ${project.run?.id} · ${project.run?.orchestrator} · started ${ago(project.run?.startedAt, now)}` : project.run !== null ? `last run ${project.run.id} ended ${ago(project.run.endedAt, now)} (${project.run.endState ?? "unknown"})` : "no runs yet"}
      actions={open ? <Badge tone="ok"><span className="live-dot" aria-hidden="true">●</span>live</Badge> : <Badge tone="idle">history</Badge>}
    >
      <div className="space-y-3">
        <ProjectProgress project={project} now={now} />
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
      <summary className="cursor-pointer text-2xs text-muted">Orchestrator action log ({history.length} latest, newest first) · full raw events on the Orchestrators and Logs pages</summary>
      <ol className="mt-1 max-h-64 overflow-auto rounded border border-line bg-panel p-2">
        {[...history].reverse().map((action, index) => (
          <li key={index} className="flex gap-2 font-mono text-2xs">
            <span className={action.status === "failed" ? "text-bad" : "text-muted"}>{statusGlyph(action.status)}</span>
            <span className="w-24 shrink-0 text-muted">{KIND_TEXT[action.kind]}</span>
            <span className="min-w-0 truncate text-fg" title={action.text}>{action.text}</span>
          </li>
        ))}
      </ol>
    </details>
  );
}

/** Re-render once a second for relative times without refetching. */
export function useNow(): number {
  const { state } = useStreamContext();
  // The stream hook already ticks a 1 s clock; derive `now` from it when present.
  return state.lastTickAt === null ? Date.now() : Math.max(Date.now(), Date.parse(state.lastTickAt));
}

/** Orchestrators page: one card per project's latest orchestrator run, open runs first. */
export function OrchestratorCards({ projectId }: { projectId: string | null }): React.ReactElement {
  const activity = useActivity(projectId);
  const now = useNow();
  const agents = activity.projects.flatMap((project) => (project.orchestrator === null ? [] : [{ project, agent: project.orchestrator }]));
  return (
    <Panel
      title="Orchestrator activity"
      description="Latest run per project, classified from its recorded events. Expand a card for its action history."
      unavailable={activity.error ?? undefined}
      isEmpty={activity.loaded && agents.length === 0}
      empty="No orchestrator runs recorded."
    >
      <div className="grid grid-cols-1 gap-2 xl:grid-cols-2">
        {agents.map(({ project, agent }) => (
          <div key={agent.id} className="min-w-0 space-y-1">
            <AgentCard agent={agent} now={now} defaultOpen={false} />
            {project.workers.length > 0 ? (
              <p className="pl-1 text-2xs text-muted">
                {project.workers.filter((w) => w.liveness !== "finished" && w.liveness !== "disconnected").length} running ·{" "}
                {project.workers.length} launched in this run — see Workers
              </p>
            ) : null}
          </div>
        ))}
      </div>
    </Panel>
  );
}

/** Workers page: worker cards grouped under their parent orchestrator run. */
export function WorkerCards({ projectId }: { projectId: string | null }): React.ReactElement {
  const activity = useActivity(projectId);
  const now = useNow();
  const groups = activity.projects.filter((project) => project.workers.length > 0);
  return (
    <Panel
      title="DeepSeek worker activity"
      description="Workers launched by each project's latest run. Task links and lifecycle stages are shown only with recorded evidence."
      unavailable={activity.error ?? undefined}
      isEmpty={activity.loaded && groups.length === 0}
      empty="No worker launched by the latest run of any project."
    >
      <div className="space-y-3">
        {groups.map((project) => {
          const live = project.workers.filter((w) => w.liveness !== "finished" && w.liveness !== "disconnected");
          return (
            <section key={project.id} aria-label={`${project.name} workers`} className="space-y-2">
              <div className="flex flex-wrap items-center gap-2 text-2xs text-muted">
                <span className="font-semibold text-fg">{project.name}</span>
                <span>parent: {project.orchestrator?.name ?? "—"} · run {project.run?.id ?? "—"}</span>
                {live.length > 1 ? <Badge tone="neutral">{live.length} in parallel</Badge> : null}
              </div>
              <div className="grid grid-cols-1 gap-2 xl:grid-cols-2">
                {[...live, ...project.workers.filter((w) => !live.includes(w))].map((worker) => (
                  <AgentCard key={worker.id} agent={worker} now={now} />
                ))}
              </div>
            </section>
          );
        })}
      </div>
    </Panel>
  );
}
