"use client";
/**
 * Visual "insights" sections for the remaining pages. Each section fetches one
 * /api/metrics/<name> payload and renders charts; the page's existing tables stay
 * below it, so no capability is lost.
 */
import { ProjectLink } from "@/components/project-link";
import { useMemo, useState } from "react";
import { AlertTriangle, Clock3, Cpu, GitCommit, HardDrive, MemoryStick, Search, ShieldAlert, Timer } from "lucide-react";

import {
  ChartCard, DonutChart, ExecutionTimeline, HBarChart, Ring, TimeAreaChart, TimeBarChart, TimeLineChart,
  bytesCompact, compact, fullTime, pct, type TimelineItem,
} from "@/components/charts";
import { RangePicker, SegmentedControl, usePersistentParam } from "@/components/filters";
import { CommitList, TokenTrend, VerificationList } from "@/components/ops";
import { useNow } from "@/components/agents";
import { EmptyState, Grid, Stat } from "@/components/page";
import { Mono, Panel } from "@/components/source";
import { Badge } from "@/components/ui/badge";
import { Table, TBody, TD, TH, THead, TR, TableWrap } from "@/components/ui/table";
import { ago, durationMs } from "@/lib/format";
import {
  useMetric, type BlockersPayload, type GitPayload, type LanesPayload, type LogsPayload, type MetricWindow,
  type OrchestratorsPayload, type PlansPayload, type SystemPayload, type TestsPayload, type UsagePayload,
} from "@/lib/metrics";
import { cn } from "@/lib/utils";

// ---------------------------------------------------------------- helpers

function useRange(fallback = "24h"): [string, (v: string) => void] {
  return usePersistentParam("range", fallback);
}

function RangeBar({ range, setRange, note }: { range: string; setRange: (v: string) => void; note?: string }): React.ReactElement {
  return (
    <div className="flex flex-wrap items-center justify-between gap-2">
      {note !== undefined ? <p className="text-2xs text-muted">{note}</p> : <span />}
      <RangePicker value={range} onChange={setRange} />
    </div>
  );
}

/** Count/sum items into window buckets. */
function bucketize<T>(items: T[], win: MetricWindow, time: (item: T) => number, values: (item: T) => Record<string, number>): Record<string, number>[] {
  const rows = new Map<number, Record<string, number>>();
  for (let t = win.from; t <= win.to; t += win.bucketMs) rows.set(t, { t });
  for (const item of items) {
    const ts = time(item);
    if (!Number.isFinite(ts) || ts < win.from) continue;
    const b = Math.floor((ts - win.from) / win.bucketMs) * win.bucketMs + win.from;
    const row = rows.get(b);
    if (row === undefined) continue;
    for (const [k, v] of Object.entries(values(item))) row[k] = (row[k] ?? 0) + v;
  }
  return [...rows.values()];
}

const STATE_TONE: Record<string, TimelineItem["tone"]> = { completed: "ok", verified: "ok", failed: "bad", blocked: "bad", interrupted: "warn", running: "accent" };

// ---------------------------------------------------------------- Projects

export function ProjectsInsights({ project }: { project: string | null }): React.ReactElement {
  const [range, setRange] = useRange("7d");
  const plans = useMetric<PlansPayload>("plans", { project }, 60_000);
  const usage = useMetric<UsagePayload>("usage", { range, project });
  const now = useNow();
  const items: TimelineItem[] = (plans.data?.plans ?? []).flatMap((p) => p.phases.filter((ph) => ph.firstCommit !== null).map((ph) => ({
    id: `${p.projectId}:${ph.id}`, lane: `${p.project} ${ph.id}`, label: `${ph.id} · ${ph.description} (${ph.state})`,
    start: Date.parse(ph.firstCommit as string), end: ph.state === "verified" ? Date.parse(ph.lastCommit as string) + 60_000 : null,
    tone: STATE_TONE[ph.state] ?? "idle", detail: `${ph.tasks.filter((t) => t.state === "verified").length}/${ph.tasks.length} tasks verified`,
  })));
  const from = items.length === 0 ? now - 86_400_000 : Math.min(...items.map((i) => i.start));
  return (
    <div className="space-y-3">
      <RangeBar range={range} setRange={setRange} />
      <div className="grid grid-cols-1 gap-3 xl:grid-cols-3">
        <ChartCard className="xl:col-span-2" title="Phase timeline" description="From the first to the last commit cited by each phase's tasks" note="Phases without cited commits are not drawn. Running phases extend to now." loading={plans.loading} empty={items.length === 0} emptyText="No phase has cited commits yet." height={Math.max(140, Math.min(14, items.length) * 26 + 30)}>
          <ExecutionTimeline items={items} from={from} to={now} now={now} />
        </ChartCard>
        <ChartCard title="Coverage" description="Verified tasks and covered requirements" loading={plans.loading} empty={(plans.data?.plans.length ?? 0) === 0} height={Math.max(140, (plans.data?.plans.length ?? 1) * 70)}>
          <div className="space-y-4">
            {(plans.data?.plans ?? []).map((p) => (
              <div key={p.projectId} className="grid grid-cols-2 gap-3">
                <Ring value={p.tasks === 0 ? null : (p.tasksVerified / p.tasks) * 100} label={`${p.project} tasks`} sub={`${p.tasksVerified}/${p.tasks} verified`} />
                <Ring value={p.requirements === 0 ? null : (p.requirementsCovered / p.requirements) * 100} label="requirements" sub={`${p.requirementsCovered}/${p.requirements} covered`} />
              </div>
            ))}
          </div>
        </ChartCard>
      </div>
      <TokenTrend usage={usage.data} loading={usage.loading} unavailable={usage.unavailable} height={200} />
    </div>
  );
}

// ---------------------------------------------------------------- Orchestrators

export function OrchestratorsInsights({ project }: { project: string | null }): React.ReactElement {
  const [range, setRange] = useRange("7d");
  const m = useMetric<OrchestratorsPayload>("orchestrators", { range, project });
  const now = useNow();
  const runs = m.data?.runs ?? [];
  const items: TimelineItem[] = runs.map((r) => ({
    id: r.run, lane: r.project, label: `${r.orchestrator} ${r.run} · ${r.endState ?? "running"}`,
    start: Date.parse(r.start), end: r.end === null ? null : Date.parse(r.end), tone: r.end === null ? "indigo" : STATE_TONE[r.endState ?? ""] ?? "idle",
    detail: `${r.model ?? "model ?"}${r.durationMs !== null ? ` · ${durationMs(r.durationMs)}` : ""}`,
  }));
  const kindTotals: Record<string, number> = {};
  for (const r of runs) for (const [k, v] of Object.entries(r.kinds)) kindTotals[k] = (kindTotals[k] ?? 0) + v;
  const kinds = Object.entries(kindTotals).filter(([k]) => k !== "message").sort((a, b) => b[1] - a[1]).map(([name, value]) => ({ name: name.replace(/_/g, " "), value }));
  const models: Record<string, number> = {};
  for (const r of runs) models[`${r.orchestrator} · ${r.model ?? "?"}`] = (models[`${r.orchestrator} · ${r.model ?? "?"}`] ?? 0) + 1;
  const durations = runs.filter((r) => r.durationMs !== null).slice(0, 15).map((r) => ({ name: `${r.project} ${r.run.slice(-6)}`, minutes: Math.round((r.durationMs as number) / 6000) / 10 }));
  return (
    <div className="space-y-3">
      <RangeBar range={range} setRange={setRange} />
      <ChartCard title="Session timeline" description="Orchestrator runs per project, coloured by end state" loading={m.loading} unavailable={m.unavailable} empty={items.length === 0} height={Math.max(110, new Set(items.map((i) => i.lane)).size * 28 + 40)}>
        <ExecutionTimeline items={items} from={m.data?.window.from ?? now} to={now} now={now} />
      </ChartCard>
      <div className="grid grid-cols-1 gap-3 xl:grid-cols-3">
        <ChartCard title="Activity distribution" description="Classified orchestrator actions in range" note="Deterministic classification of recorded commands and tool uses (no model calls)." loading={m.loading} empty={kinds.length === 0} height={220}>
          <HBarChart data={kinds.slice(0, 10)} series={[{ key: "value", label: "Actions", color: "var(--color-c3)" }]} />
        </ChartCard>
        <ChartCard title="Model usage" description="Runs by orchestrator and model" loading={m.loading} empty={runs.length === 0} height={220}>
          <DonutChart centerLabel="runs" data={Object.entries(models).map(([name, value]) => ({ name, value }))} />
        </ChartCard>
        <ChartCard title="Session duration" description="Completed runs, minutes" loading={m.loading} empty={durations.length === 0} height={220}>
          <HBarChart data={durations} series={[{ key: "minutes", label: "Minutes", color: "var(--color-c1)" }]} format={(v) => `${v}m`} />
        </ChartCard>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- Workers

export function WorkersInsights({ project }: { project: string | null }): React.ReactElement {
  const [range, setRange] = useRange("24h");
  const usage = useMetric<UsagePayload>("usage", { range, project, kind: "worker" });
  const now = useNow();
  const sessions = usage.data?.sessions ?? [];
  const items: TimelineItem[] = sessions.slice(0, 60).map((s) => ({
    id: s.id, lane: s.project ?? "—", label: `${s.id.slice(0, 18)} · ${compact(s.total ?? 0)} tokens`,
    start: Date.parse(s.start), end: s.end === null ? null : Date.parse(s.end), tone: s.end === null ? "cyan" : "ok",
    detail: `${s.model ?? ""} · ${s.modelCalls ?? 0} model calls`,
  }));
  const byLane = useMemo(() => {
    // one lane per concurrent slot so parallel sessions are visibly stacked
    const slots: number[] = [];
    return items.sort((a, b) => a.start - b.start).map((item) => {
      let slot = slots.findIndex((end) => end <= item.start);
      if (slot === -1) { slots.push(0); slot = slots.length - 1; }
      slots[slot] = item.end ?? Number.POSITIVE_INFINITY;
      return { ...item, lane: `${item.lane} · slot ${slot + 1}` };
    });
  }, [items]);
  const top = [...sessions].sort((a, b) => (b.total ?? 0) - (a.total ?? 0)).slice(0, 12).map((s) => ({ name: `${s.project ?? ""} ${s.id.slice(6, 14)}`, freshInput: s.freshInput ?? 0, cachedInput: s.cachedInput ?? 0, output: s.output ?? 0 }));
  const durations = sessions.filter((s) => s.end !== null).slice(0, 15).map((s) => ({ name: `${s.project ?? ""} ${s.id.slice(6, 14)}`, minutes: Math.round((Date.parse(s.end as string) - Date.parse(s.start)) / 6000) / 10 }));
  const open = sessions.filter((s) => s.end === null).length;
  return (
    <div className="space-y-3">
      <RangeBar range={range} setRange={setRange} note={`${sessions.length} DeepSeek sessions in range · ${open} open`} />
      <ChartCard title="Parallel execution" description="Hermes worker sessions; overlapping sessions get separate slots" loading={usage.loading} unavailable={usage.unavailable} empty={byLane.length === 0} height={Math.max(120, new Set(byLane.map((i) => i.lane)).size * 26 + 40)}>
        <ExecutionTimeline items={byLane} from={usage.data?.window.from ?? now} to={now} now={now} />
      </ChartCard>
      <div className="grid grid-cols-1 gap-3 xl:grid-cols-2">
        <ChartCard title="Token comparison" description="Largest worker sessions in range" loading={usage.loading} empty={top.length === 0} height={Math.max(160, top.length * 26 + 40)}>
          <HBarChart data={top} series={[{ key: "freshInput", label: "Fresh input", color: "var(--color-c1)" }, { key: "cachedInput", label: "Cached input", color: "var(--color-c2)" }, { key: "output", label: "Output", color: "var(--color-c5)" }]} />
        </ChartCard>
        <ChartCard title="Session duration" description="Ended worker sessions, minutes" loading={usage.loading} empty={durations.length === 0} height={Math.max(160, durations.length * 26 + 40)}>
          <HBarChart data={durations} series={[{ key: "minutes", label: "Minutes", color: "var(--color-c4)" }]} format={(v) => `${v}m`} />
        </ChartCard>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- Lanes

export function LanesInsights(): React.ReactElement {
  const [range, setRange] = useRange("24h");
  const m = useMetric<LanesPayload>("lanes", { range });
  const t = m.data?.telemetry ?? null;
  const lanes = [...new Set((t?.laneContext ?? []).flatMap((row) => Object.keys(row).filter((k) => k !== "t")))];
  return (
    <div className="space-y-3">
      <RangeBar range={range} setRange={setRange} note={t?.collectorStartedAt ? `Telemetry since ${fullTime(t.collectorStartedAt)}` : "Lane history starts when the telemetry collector runs."} />
      <div className="grid grid-cols-1 gap-3 xl:grid-cols-3">
        <ChartCard className="xl:col-span-2" title="Context growth" description="Lane session context size (tokens) over time" note="Sampled every 30 s from Hermes' current prompt size for each lane session." loading={m.loading} unavailable={t === null ? "Telemetry collector has not recorded lanes yet." : null} empty={lanes.length === 0} emptyText="No lane activity sampled in this range." height={220}>
          {t !== null && m.data !== null ? <TimeLineChart data={t.laneContext} bucketMs={m.data.window.bucketMs} series={lanes.map((key) => ({ key, label: key.replace(/^[0-9a-f]{12}-/, "") }))} /> : null}
        </ChartCard>
        <Panel title="Session reuse and rotation" description="Lane session changes observed by the collector" isEmpty={(t?.laneEvents.length ?? 0) === 0} empty="No rotation observed in this range.">
          <ul className="max-h-48 space-y-1 overflow-y-auto text-2xs">
            {(t?.laneEvents ?? []).map((e, i) => (
              <li key={i} className="flex min-w-0 gap-2">
                <Badge tone={e.reason === "session rotated" ? "warn" : "neutral"}>{e.reason}</Badge>
                <span className="min-w-0 truncate text-fg">{e.lane.replace(/^[0-9a-f]{12}-/, "")}</span>
                <span className="ml-auto shrink-0 text-faint">{fullTime(e.ts)}</span>
              </li>
            ))}
          </ul>
        </Panel>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- Tasks (Kanban)

const COLUMNS = [
  { key: "pending", label: "Pending", tone: "idle" },
  { key: "running", label: "Running", tone: "neutral" },
  { key: "verifying", label: "Verifying", tone: "warn" },
  { key: "verified", label: "Completed", tone: "ok" },
  { key: "blocked", label: "Blocked", tone: "bad" },
] as const;

export function TaskBoard({ project }: { project: string | null }): React.ReactElement {
  const plans = useMetric<PlansPayload>("plans", { project }, 30_000);
  const [phaseFilter, setPhaseFilter] = useState("all");
  const list = plans.data?.plans ?? [];
  if (plans.loading) return <Panel title="Task board"><div className="skeleton h-40" /></Panel>;
  if (plans.unavailable) return <Panel title="Task board" unavailable={plans.unavailable}>{null}</Panel>;
  if (list.length === 0) return <Panel title="Task board"><EmptyState title="No implementation plan">Task boards come from each project's persistent implementation plan.</EmptyState></Panel>;
  return (
    <div className="space-y-4">
      {list.map((plan) => {
        const tasks = plan.phases.flatMap((phase) => phase.tasks.map((task) => ({
          ...task, phase: phase.id,
          // "verifying": running with commits recorded, awaiting verification evidence
          column: task.state === "running" && task.commits.length > 0 ? "verifying" : task.state,
        }))).filter((t) => phaseFilter === "all" || t.phase === phaseFilter);
        return (
          <Panel key={plan.projectId} title={<><ProjectLink id={plan.projectId}>{plan.project}</ProjectLink> task board</>} description={`${plan.tasksVerified}/${plan.tasks} tasks verified · ${plan.requirementsCovered}/${plan.requirements} requirements covered`}
            actions={<SegmentedControl label="Phase" value={phaseFilter} onChange={setPhaseFilter} options={[{ value: "all", label: "All" }, ...plan.phases.map((p) => ({ value: p.id, label: p.id }))]} />}>
            <div className="mb-3 space-y-1.5">
              {plan.phases.filter((p) => phaseFilter === "all" || p.id === phaseFilter).map((phase) => {
                const v = phase.tasks.filter((t) => t.state === "verified").length;
                return (
                  <div key={phase.id} className="grid grid-cols-[48px_1fr_auto] items-center gap-2 text-2xs">
                    <Mono className="text-muted">{phase.id}</Mono>
                    <div className="h-1.5 overflow-hidden rounded-full bg-line" title={phase.description}>
                      <div className={cn("h-full rounded-full", phase.state === "verified" ? "bg-ok" : phase.state === "blocked" ? "bg-bad" : "bg-accent")} style={{ width: `${phase.tasks.length === 0 ? 0 : (v / phase.tasks.length) * 100}%` }} />
                    </div>
                    <span className="text-muted">{v}/{phase.tasks.length}{phase.dependsOn.length > 0 ? ` · after ${phase.dependsOn.join(", ")}` : ""}</span>
                  </div>
                );
              })}
            </div>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-5">
              {COLUMNS.map((col) => {
                const items = tasks.filter((t) => t.column === col.key);
                return (
                  <section key={col.key} aria-label={col.label} className="min-w-0 rounded-[16px] border border-line bg-panel-2 p-2.5">
                    <div className="mb-2 flex items-center justify-between px-1">
                      <span className="text-xs font-semibold text-fg">{col.label}</span>
                      <Badge tone={col.tone}>{items.length}</Badge>
                    </div>
                    <ul className="max-h-[420px] space-y-1.5 overflow-y-auto">
                      {items.map((t) => (
                        <li key={t.id} className="rounded-xl border border-line bg-panel p-2.5">
                          <div className="flex items-center justify-between gap-2">
                            <Mono className="truncate text-2xs text-fg">{t.id}</Mono>
                            <span className="shrink-0 text-[10px] text-faint">{t.phase}</span>
                          </div>
                          <p className="mt-1 line-clamp-3 text-2xs text-muted" title={t.description}>{t.description}</p>
                          <div className="mt-1.5 flex flex-wrap gap-1 text-[10px] text-faint">
                            {t.requirementIds.length > 0 ? <span>{t.requirementIds.length} req</span> : null}
                            {t.commits.length > 0 ? <span className="inline-flex items-center gap-0.5"><GitCommit className="size-2.5" aria-hidden="true" />{t.commits.length}</span> : null}
                          </div>
                        </li>
                      ))}
                      {items.length === 0 ? <li className="px-1 py-2 text-center text-2xs text-faint">—</li> : null}
                    </ul>
                  </section>
                );
              })}
            </div>
          </Panel>
        );
      })}
    </div>
  );
}

// ---------------------------------------------------------------- Logs

const LEVEL_COLOR: Record<string, string> = { DEBUG: "var(--color-idle)", INFO: "var(--color-c1)", WARNING: "var(--color-c5)", ERROR: "var(--color-c7)", CRITICAL: "var(--color-c6)" };

export function LogsInsights(): React.ReactElement {
  const [range, setRange] = useRange("6h");
  const [q, setQ] = usePersistentParam("q", "");
  const [level, setLevel] = usePersistentParam("level", "");
  const [draft, setDraft] = useState(q);
  const m = useMetric<LogsPayload>("logs", { range, q, level }, 15_000);
  const now = useNow();
  const levels = Object.entries(m.data?.levels ?? {}).map(([name, value]) => ({ name, value, color: LEVEL_COLOR[name] }));
  return (
    <div className="space-y-3">
      <RangeBar range={range} setRange={setRange} note="Hermes agent.log and errors.log, parsed and redacted" />
      <div className="grid grid-cols-1 gap-3 xl:grid-cols-3">
        <ChartCard className="xl:col-span-2" title="Event frequency" description="Log lines per interval by level" loading={m.loading} unavailable={m.unavailable} empty={(m.data?.total ?? 0) === 0} height={200}>
          {m.data !== null ? <TimeBarChart data={m.data.histogram} bucketMs={m.data.window.bucketMs} series={["ERROR", "WARNING", "INFO", "DEBUG", "CRITICAL"].filter((l) => m.data?.levels[l]).map((l) => ({ key: l, label: l, color: LEVEL_COLOR[l] }))} /> : null}
        </ChartCard>
        <ChartCard title="Severity distribution" loading={m.loading} empty={levels.length === 0} height={200}>
          <DonutChart data={levels} centerLabel="lines" />
        </ChartCard>
      </div>
      <Panel title="Structured log search" description={m.data === null ? undefined : `${m.data.matched} of ${m.data.total} lines match · newest 400 shown`} bodyClassName="p-0"
        actions={
          <form className="flex flex-wrap items-center gap-2" onSubmit={(e) => { e.preventDefault(); setQ(draft); }}>
            <label className="relative">
              <span className="sr-only">Search logs</span>
              <Search className="pointer-events-none absolute left-2 top-1/2 size-3 -translate-y-1/2 text-faint" aria-hidden="true" />
              <input value={draft} onChange={(e) => setDraft(e.target.value)} placeholder="Search message or logger" className="w-52 rounded-md border border-line-2 bg-panel py-1 pl-6 pr-2 text-2xs text-fg outline-none focus:border-accent" />
            </label>
            <SegmentedControl label="Level" value={level} onChange={setLevel} options={[{ value: "", label: "All" }, { value: "ERROR", label: "Error" }, { value: "WARNING", label: "Warn" }, { value: "INFO", label: "Info" }]} />
          </form>
        }>
        <div className="max-h-[420px] overflow-y-auto">
          <TableWrap>
            <Table>
              <THead><TR><TH>When</TH><TH>Level</TH><TH>Source</TH><TH>Logger</TH><TH>Message</TH></TR></THead>
              <TBody>
                {(m.data?.entries ?? []).map((e, i) => (
                  <TR key={i}>
                    <TD className="whitespace-nowrap text-muted" title={e.t === null ? undefined : fullTime(e.t)}>{e.t === null ? "—" : ago(new Date(e.t).toISOString(), now)}</TD>
                    <TD><Badge tone={e.level === "ERROR" || e.level === "CRITICAL" ? "bad" : e.level === "WARNING" ? "warn" : "neutral"}>{e.level}</Badge></TD>
                    <TD className="text-muted">{e.source}</TD>
                    <TD className="max-w-40 truncate font-mono text-2xs text-muted" title={e.logger}>{e.logger}</TD>
                    <TD className="max-w-[640px] truncate font-mono text-2xs" title={e.message}>{e.message}</TD>
                  </TR>
                ))}
              </TBody>
            </Table>
          </TableWrap>
        </div>
      </Panel>
    </div>
  );
}

// ---------------------------------------------------------------- Git

export function GitInsights({ project }: { project: string | null }): React.ReactElement {
  const [range, setRange] = useRange("7d");
  const m = useMetric<GitPayload>("git", { range, project }, 60_000);
  const now = useNow();
  const commits = m.data?.commits ?? [];
  const series = m.data === null ? [] : bucketize(commits, m.data.window, (c) => Date.parse(c.date), (c) => ({ commits: 1, verified: c.verified ? 1 : 0, additions: c.additions, deletions: -c.deletions }));
  const verified = commits.filter((c) => c.verified);
  return (
    <div className="space-y-3">
      <RangeBar range={range} setRange={setRange} note={`${commits.length} commits · ${verified.length} cited by verified plan tasks`} />
      <Grid columns={4}>
        <Stat icon={GitCommit} label="Commits" value={commits.length} />
        <Stat label="Lines added" value={compact(commits.reduce((n, c) => n + c.additions, 0))} tone="ok" />
        <Stat label="Lines removed" value={compact(commits.reduce((n, c) => n + c.deletions, 0))} tone="bad" />
        <Stat label="Verified commits" value={verified.length} hint="cited by a verified plan task" tone="accent" />
      </Grid>
      <div className="grid grid-cols-1 gap-3 xl:grid-cols-2">
        <ChartCard title="Commit activity" loading={m.loading} unavailable={m.unavailable} empty={commits.length === 0} height={200}>
          {m.data !== null ? <TimeBarChart data={series} bucketMs={m.data.window.bucketMs} series={[{ key: "commits", label: "Commits", color: "var(--color-c1)" }]} /> : null}
        </ChartCard>
        <ChartCard title="Additions and deletions" description="Lines per interval (deletions below zero)" loading={m.loading} empty={commits.length === 0} height={200}>
          {m.data !== null ? <TimeBarChart data={series} bucketMs={m.data.window.bucketMs} series={[{ key: "additions", label: "Additions", color: "var(--color-ok)" }, { key: "deletions", label: "Deletions", color: "var(--color-bad)" }]} format={(v) => compact(Math.abs(v))} /> : null}
        </ChartCard>
      </div>
      <Panel title="Recent verified implementation commits" description="Commits cited by verified tasks in an implementation plan">
        <CommitList commits={verified} now={now} limit={10} />
      </Panel>
    </div>
  );
}

// ---------------------------------------------------------------- Tests

export function TestsInsights({ project }: { project: string | null }): React.ReactElement {
  const [range, setRange] = useRange("7d");
  const m = useMetric<TestsPayload>("tests", { range, project }, 60_000);
  const now = useNow();
  const rows = m.data?.rows ?? [];
  const series = m.data === null ? [] : bucketize(rows, m.data.window, (r) => Date.parse(r.at), (r) => ({ passed: r.passed ? 1 : 0, failed: r.passed ? 0 : 1 }));
  const counted = rows.filter((r) => r.testsPassed !== null).map((r) => ({ t: Date.parse(r.at), tests: r.testsPassed as number }));
  const passRate = rows.length === 0 ? null : (rows.filter((r) => r.passed).length / rows.length) * 100;
  return (
    <div className="space-y-3">
      <RangeBar range={range} setRange={setRange} note="FORCE independent verification checks" />
      <Grid columns={4}>
        <Stat label="Checks run" value={rows.length} />
        <Stat label="Passed" value={rows.filter((r) => r.passed).length} tone="ok" />
        <Stat label="Failed" value={rows.filter((r) => !r.passed).length} tone={rows.some((r) => !r.passed) ? "bad" : undefined} />
        <Stat label="Pass rate" value={pct(passRate)} />
      </Grid>
      <div className="grid grid-cols-1 gap-3 xl:grid-cols-3">
        <ChartCard title="Pass / fail trend" loading={m.loading} unavailable={m.unavailable} empty={rows.length === 0} emptyText="No FORCE verification ran in this range." height={200}>
          {m.data !== null ? <TimeBarChart data={series} bucketMs={m.data.window.bucketMs} series={[{ key: "passed", label: "Passed", color: "var(--color-ok)" }, { key: "failed", label: "Failed", color: "var(--color-bad)" }]} /> : null}
        </ChartCard>
        <ChartCard title="Test count growth" description="Tests passed, when the check output reports a count" loading={m.loading} empty={counted.length === 0} emptyText="Check summaries in this range do not report test counts." height={200}>
          {m.data !== null ? <TimeLineChart data={counted} bucketMs={m.data.window.bucketMs} series={[{ key: "tests", label: "Tests passed", color: "var(--color-c4)" }]} /> : null}
        </ChartCard>
        <ChartCard title="Verification duration" loading={false} unavailable="FORCE does not record how long each verification check takes, so durations are not shown." height={200}><span /></ChartCard>
      </div>
      <Panel title="Latest test results"><VerificationList rows={rows} now={now} limit={10} /></Panel>
    </div>
  );
}

// ---------------------------------------------------------------- Blockers

export function BlockersInsights({ project }: { project: string | null }): React.ReactElement {
  const [range, setRange] = useRange("7d");
  const m = useMetric<BlockersPayload>("blockers", { project }, 30_000);
  const now = useNow();
  const incidents = m.data?.incidents ?? [];
  const spanMs = { "15m": 9e5, "1h": 3.6e6, "6h": 2.16e7, "24h": 8.64e7, "7d": 6.048e8 }[range as "15m"] ?? null;
  const from = spanMs === null ? Math.min(now - 3.6e6, ...incidents.map((i) => Date.parse(i.at))) : now - spanMs;
  const scoped = incidents.filter((i) => Date.parse(i.at) >= from);
  const bucketMs = Math.max(3.6e6, Math.ceil((now - from) / 30 / 3.6e6) * 3.6e6);
  const win: MetricWindow = { range, from: Math.floor(from / bucketMs) * bucketMs, to: now, bucketMs };
  const freq = bucketize(scoped, win, (i) => Date.parse(i.at), (i) => ({ [i.state]: 1 }));
  const categories: Record<string, number> = {};
  for (const i of scoped) categories[i.category] = (categories[i.category] ?? 0) + 1;
  const recovered = scoped.filter((i) => i.recoveryMs !== null);
  return (
    <div className="space-y-3">
      <RangeBar range={range} setRange={setRange} note="Derived from FORCE state transitions and recovery reports" />
      <Grid columns={4}>
        <Stat icon={ShieldAlert} label="Incidents" value={scoped.length} hint="blocked, failed or interrupted" />
        <Stat label="Recovered" value={recovered.length} tone="ok" />
        <Stat label="Unresolved" value={scoped.length - recovered.length} tone={scoped.length - recovered.length > 0 ? "warn" : undefined} />
        <Stat icon={Timer} label="Median recovery" value={recovered.length === 0 ? "—" : durationMs([...recovered].sort((a, b) => (a.recoveryMs as number) - (b.recoveryMs as number))[Math.floor(recovered.length / 2)].recoveryMs as number)} />
      </Grid>
      <div className="grid grid-cols-1 gap-3 xl:grid-cols-3">
        <ChartCard title="Blocker categories" note="Deterministic keyword classification of the recorded reason." loading={m.loading} unavailable={m.unavailable} empty={scoped.length === 0} height={210}>
          <DonutChart centerLabel="incidents" data={Object.entries(categories).map(([name, value]) => ({ name, value }))} />
        </ChartCard>
        <ChartCard title="Failure frequency" loading={m.loading} empty={scoped.length === 0} height={210}>
          <TimeBarChart data={freq} bucketMs={win.bucketMs} series={[{ key: "blocked", label: "Blocked", color: "var(--color-bad)" }, { key: "failed", label: "Failed", color: "var(--color-c6)" }, { key: "interrupted", label: "Interrupted", color: "var(--color-warn)" }]} />
        </ChartCard>
        <ChartCard title="Recovery duration" description="Time from incident to next running state" loading={m.loading} empty={recovered.length === 0} height={210}>
          <HBarChart data={recovered.slice(0, 10).map((i) => ({ name: `${i.project ?? ""} ${new Date(i.at).toLocaleDateString(undefined, { month: "short", day: "numeric" })}`, hours: Math.round(((i.recoveryMs as number) / 3.6e6) * 10) / 10 }))} series={[{ key: "hours", label: "Hours", color: "var(--color-c1)" }]} format={(v) => `${v}h`} />
        </ChartCard>
      </div>
      <Panel title="Recovery history" description="Incidents and how they ended, newest first" bodyClassName="p-0" isEmpty={scoped.length === 0} empty="No incidents in this range.">
        <TableWrap>
          <Table>
            <THead><TR><TH>When</TH><TH>Project</TH><TH>State</TH><TH>Category</TH><TH>Reason</TH><TH className="text-right">Recovery</TH></TR></THead>
            <TBody>
              {scoped.slice(0, 50).map((i, k) => (
                <TR key={k}>
                  <TD className="whitespace-nowrap text-muted">{ago(i.at, now)}</TD>
                  <TD><ProjectLink id={i.projectId}>{i.project ?? "—"}</ProjectLink></TD>
                  <TD><Badge tone={i.state === "interrupted" ? "warn" : "bad"}>{i.state}</Badge></TD>
                  <TD className="text-muted">{i.category}</TD>
                  <TD className="max-w-96 truncate text-2xs" title={i.reason ?? undefined}>{i.reason ?? "—"}</TD>
                  <TD className="text-right">{i.recoveryMs === null ? <Badge tone="warn">open</Badge> : durationMs(i.recoveryMs)}</TD>
                </TR>
              ))}
            </TBody>
          </Table>
        </TableWrap>
      </Panel>
    </div>
  );
}

// ---------------------------------------------------------------- System

const GROUP_COLOR: Record<string, string> = { force: "var(--color-c1)", hermes: "var(--color-c2)", claude: "var(--color-c5)", codex: "var(--color-c3)", worker: "var(--color-c4)" };

export function SystemInsights(): React.ReactElement {
  const [range, setRange] = useRange("6h");
  const m = useMetric<SystemPayload>("system", { range }, 30_000);
  const t = m.data?.telemetry;
  const tele = t !== undefined && t.available ? t : null;
  const mem = tele === null ? [] : tele.memUsed.map((row) => ({ t: row.t, used: row.host }));
  const memTotal = tele?.memTotal.at(-1)?.host ?? null;
  const diskUsed = tele?.diskUsed.at(-1)?.home ?? null;
  const diskTotal = tele?.diskTotal.at(-1)?.home ?? null;
  const groups = [...new Set((tele?.procCpu ?? []).flatMap((row) => Object.keys(row).filter((k) => k !== "t")))];
  const procNow = Object.entries((m.data?.processes ?? []).reduce<Record<string, { cpu: number; rss: number; n: number }>>((acc, p) => {
    const g = acc[p.group] ?? { cpu: 0, rss: 0, n: 0 };
    g.cpu += p.cpu; g.rss += p.rssBytes; g.n += 1; acc[p.group] = g; return acc;
  }, {}));
  const d = m.data?.dashboard;
  return (
    <div className="space-y-3">
      <RangeBar range={range} setRange={setRange} note={tele?.collectorStartedAt ? `Telemetry every 30 s since ${fullTime(tele.collectorStartedAt)} · raw 48 h, hourly rollups 30 days` : "History starts when the telemetry collector runs."} />
      <Grid columns={4}>
        <Stat icon={Cpu} label="Host CPU" value={pct(tele?.cpu.at(-1)?.host ?? null)} spark={undefined} />
        <Stat icon={MemoryStick} label="Memory used" value={bytesCompact(mem.at(-1)?.used ?? null)} hint={memTotal === null ? undefined : `of ${bytesCompact(memTotal)}`} />
        <Stat icon={HardDrive} label="Disk used" value={diskUsed === null || diskTotal === null ? "—" : pct((diskUsed / diskTotal) * 100)} hint={diskTotal === null ? undefined : `${bytesCompact(diskUsed)} of ${bytesCompact(diskTotal)}`} />
        <Stat icon={Clock3} label="Dashboard" value={bytesCompact(d?.rssBytes ?? null)} hint={d === undefined ? undefined : `RSS · up ${durationMs(d.uptimeSec * 1000)} · telemetry db ${bytesCompact(m.data?.telemetryDbBytes ?? null)}`} />
      </Grid>
      <div className="grid grid-cols-1 gap-3 xl:grid-cols-2">
        <ChartCard title="Host CPU" description="Average utilisation per interval" loading={m.loading} unavailable={t !== undefined && !t.available ? t.reason : m.unavailable} empty={(tele?.cpu.length ?? 0) === 0} height={200}>
          {tele !== null && m.data !== null ? <TimeLineChart data={tele.cpu} bucketMs={m.data.window.bucketMs} domain={[0, 100]} format={(v) => `${Math.round(v)}%`} series={[{ key: "host", label: "CPU", color: "var(--color-c1)" }]} /> : null}
        </ChartCard>
        <ChartCard title="Memory" description="Used memory (os.totalmem − os.freemem)" note="macOS reports file cache and compressed memory as used, so this is higher than Activity Monitor's memory pressure." loading={m.loading} empty={mem.length === 0} height={200}>
          {m.data !== null ? <TimeAreaChart stacked={false} data={mem} bucketMs={m.data.window.bucketMs} format={bytesCompact} series={[{ key: "used", label: "Used", color: "var(--color-c2)" }]} /> : null}
        </ChartCard>
        <ChartCard title="Agent process CPU" description="Summed %CPU by process group (ps)" loading={m.loading} empty={groups.length === 0} height={200}>
          {tele !== null && m.data !== null ? <TimeAreaChart data={tele.procCpu} bucketMs={m.data.window.bucketMs} format={(v) => `${Math.round(v)}%`} series={groups.map((g) => ({ key: g, label: g, color: GROUP_COLOR[g] }))} /> : null}
        </ChartCard>
        <ChartCard title="Agent process memory" description="Summed RSS by process group" loading={m.loading} empty={groups.length === 0} height={200}>
          {tele !== null && m.data !== null ? <TimeAreaChart data={tele.procRss} bucketMs={m.data.window.bucketMs} format={bytesCompact} series={groups.map((g) => ({ key: g, label: g, color: GROUP_COLOR[g] }))} /> : null}
        </ChartCard>
      </div>
      <Panel title="Process resources now" description="Grouped by command line (codex includes the Codex desktop app if running)" bodyClassName="p-0" isEmpty={procNow.length === 0} empty="No agent processes running.">
        <TableWrap>
          <Table>
            <THead><TR><TH>Group</TH><TH className="text-right">Processes</TH><TH className="text-right">CPU</TH><TH className="text-right">Memory (RSS)</TH></TR></THead>
            <TBody>
              {procNow.sort((a, b) => b[1].rss - a[1].rss).map(([group, g]) => (
                <TR key={group}>
                  <TD><span className="inline-flex items-center gap-1.5"><span className="size-2 rounded-sm" style={{ background: GROUP_COLOR[group] }} aria-hidden="true" />{group}</span></TD>
                  <TD className="text-right font-mono">{g.n}</TD>
                  <TD className="text-right font-mono">{pct(g.cpu, 1)}</TD>
                  <TD className="text-right font-mono">{bytesCompact(g.rss)}</TD>
                </TR>
              ))}
            </TBody>
          </Table>
        </TableWrap>
      </Panel>
      {diskUsed !== null && diskTotal !== null ? null : <p className="flex items-center gap-1.5 text-2xs text-muted"><AlertTriangle className="size-3" aria-hidden="true" />Disk usage appears after the first telemetry sample.</p>}
    </div>
  );
}
