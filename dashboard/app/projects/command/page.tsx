"use client";
import { WorkerEfficiency } from "@/components/worker-efficiency";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Suspense, useState } from "react";
import { Activity, Bot, ClipboardCheck, FolderGit2, Workflow } from "lucide-react";
import "@xyflow/react/dist/style.css";

import { agentStatus } from "@/lib/network";
import { ProjectProgress, ProjectTimeline, useNow } from "@/components/agents";
import { ChartCard, compact, bytesCompact, HBarChart, TimeAreaChart, TimeBarChart } from "@/components/charts";
import { CommandNetwork } from "@/components/command-network";
import { Grid, PageHeader, Stat } from "@/components/page";
import { Panel } from "@/components/source";
import { StateBadge } from "@/components/state";
import { useStreamContext, useStreamFilter } from "@/components/stream-provider";
import { useApi } from "@/lib/api";
import { useMetric, type BlockersPayload, type TestsPayload, type UsagePayload } from "@/lib/metrics";
import type { CompletionReceipt, ProjectActivity, Run, Src } from "@/lib/types";

interface CommandData {
  activity: ProjectActivity | null;
  runs: Pick<Run, "id" | "orchestrator" | "model" | "startedAt" | "endedAt" | "endState">[];
  resources: { processes: number; cpuPercent: number; rssBytes: number } | null;
  requirements: { id: string; description: string; source: { startLine: number; endLine: number }; conditions: { id: string; checks: string[] }[]; verified: boolean }[];
  receipt: CompletionReceipt | null;
}

const tokenSeries = [
  { key: "freshInput", label: "Fresh input", color: "var(--color-c1)" },
  { key: "cachedInput", label: "Cached input", color: "var(--color-c2)" },
  { key: "cacheWrite", label: "Cache writes", color: "var(--color-c3)" },
  { key: "output", label: "Output", color: "var(--color-c5)" },
];

export default function CommandPage() {
  return <Suspense fallback={<PageHeader icon={Workflow} title="Project command centre" subtitle="Loading project…" />}>
    <CommandRoute />
  </Suspense>;
}

function CommandRoute() {
  const id = useSearchParams().get("id");
  return id && /^[a-f0-9]{12}$/.test(id) ? <ProjectCommand key={id} id={id} /> :
    <div><Link href="/projects" className="text-accent">Projects</Link><p className="mt-4 text-muted">Select a registered project to open its command centre.</p></div>;
}

function ProjectCommand({ id }: { id: string }) {
  const now = useNow();
  const { state } = useStreamContext();
  useStreamFilter(id);
  const [runId, setRunId] = useState("");
  const path = "/api/projects/" + id + "/command";
  const meta = useApi<Src<CommandData>>(path, 15_000);
  const history = useApi<Src<CommandData>>(runId ? path + "?run=" + encodeURIComponent(runId) : null, 0);
  const data = meta.data?.available ? meta.data.data : null;
  const live = state.snapshot?.activity?.find(project => project.id === id);
  const baseline = data?.activity;
  // A stale snapshot from before the last run ended must not replace its final state.
  const latest = live && (!baseline?.run || live.run && (live.run.startedAt > baseline.run.startedAt ||
    live.run.id === baseline.run.id && baseline.run.endedAt === null)) ? live : baseline;
  const historical = history.data?.available ? history.data.data.activity : null;
  const project = runId ? (historical?.run?.id === runId ? historical : null) : latest;
  const error = runId ? history.error ?? (history.data && !history.data.available ? history.data.reason : null) : meta.error ?? (meta.data && !meta.data.available ? meta.data.reason : null);

  return <div className="min-w-0 space-y-4">
    <PageHeader icon={Workflow} title={latest?.name ?? "Project command centre"} subtitle={latest ? "Project command centre · " + latest.path : undefined}
      actions={latest && <>
        <StateBadge state={latest.state} />
        <Link href={`/projects?id=${encodeURIComponent(id)}`} className="force-control inline-flex items-center gap-1.5 px-2.5 text-xs hover:no-underline"><FolderGit2 size={14} aria-hidden="true" /> Records</Link>
        <label className="flex min-w-0 items-center gap-2 text-xs text-muted">Run
          <select className="force-control max-w-[min(68vw,280px)] px-2" value={runId} onChange={event => setRunId(event.target.value)}>
            <option value="">Latest / live</option>
            {data?.runs.map(run => <option key={run.id} value={run.id}>{run.orchestrator} · {new Date(run.startedAt).toLocaleString()} · {run.endState ?? "open"}</option>)}
          </select>
        </label>
      </>} />
    {error && <p role="alert" className="text-sm text-bad">{error}</p>}
    {project ? <>
      <Grid columns={4}>
        <Stat icon={Workflow} label="Orchestrator" value={project.orchestrator?.model ?? "—"} hint={project.orchestrator?.name ?? "No orchestrator recorded"} />
        <Stat icon={Bot} label="Workers in view" value={project.workers.length} hint={`${project.workers.filter(worker => agentStatus(worker) === "active").length} active`} />
        <Stat icon={ClipboardCheck} label="Verified tasks" value={project.plan ? `${project.plan.tasksVerified}/${project.plan.tasksTotal}` : "—"} hint="From the project plan" tone="ok" />
        <Stat icon={Activity} label="Current phase" value={project.plan?.currentPhase?.id ?? "—"} hint={project.plan?.currentPhase?.description} />
      </Grid>
      <Panel title="Phase and task progress"><ProjectProgress project={project} now={now} /></Panel>
      <CommandNetwork key={runId || "live"} project={project} historical={Boolean(runId)} />
      <Panel title="Agent execution timeline"><ProjectTimeline project={project} now={now} />{!project.orchestrator?.startedAt && <p className="text-sm text-muted">No agent executions recorded.</p>}</Panel>
      {data && <ProjectPlan data={data} project={latest ?? project} />}
      <WorkerEfficiency project={id} />
      <ProjectAnalytics id={id} resources={data?.resources ?? null} />
    </> : !error && <p className="text-sm text-muted">Loading project activity…</p>}
  </div>;
}

function ProjectPlan({ data, project }: { data: CommandData; project: ProjectActivity }) {
  const verified = data.requirements.filter(requirement => requirement.verified).length;
  return <Panel title="Requirements and dependencies">
    <p className="mb-2 text-sm text-muted">{data.requirements.length ? `${verified} of ${data.requirements.length} requirements independently verified` : "No planned requirements recorded."}
      {data.receipt && " · completion receipt " + data.receipt.head.slice(0, 12)}</p>
    {data.requirements.length > 0 && <details className="text-sm"><summary className="cursor-pointer text-accent">Requirement evidence</summary>
      <ul className="mt-2 space-y-2">{data.requirements.map(requirement => <li key={requirement.id}>
        <strong>{requirement.id} · {requirement.description}</strong>
        <p className="text-xs text-muted">Specification lines {requirement.source.startLine}–{requirement.source.endLine} · {requirement.verified ? "Verified" : "No current independent receipt"}</p>
        <p className="text-xs text-muted">{requirement.conditions.map(condition => condition.id + " (" + condition.checks.join(", ") + ")").join(" · ") || "No mapped conditions"}</p>
      </li>)}</ul>
    </details>}
    {project.plan && <details className="mt-3 text-sm"><summary className="cursor-pointer text-accent">Phase dependencies and tasks</summary>
      <ol className="mt-2 space-y-3">{project.plan.phases.map(phase => <li key={phase.id}>
        <strong>{phase.id} · {phase.description}</strong> <span className="text-muted">· {phase.state}</span>
        <p className="text-xs text-muted">Depends on {phase.dependsOn.join(", ") || "no earlier phase"}. Dependencies apply to the phase.</p>
        <ul className="ml-4 text-xs">{phase.tasks.map(task => <li key={task.id}>{task.id} · {task.description} · {task.state} · {task.commits} commits</li>)}</ul>
      </li>)}</ol>
    </details>}
  </Panel>;
}

function ProjectAnalytics({ id, resources }: { id: string; resources: CommandData["resources"] }) {
  const usage = useMetric<UsagePayload>("usage", { project: id, range: "7d" });
  const tests = useMetric<TestsPayload>("tests", { project: id, range: "7d" });
  const blockers = useMetric<BlockersPayload>("blockers", { project: id });
  const totals = usage.data?.totals;
  const sessions = usage.data?.sessions ?? [];
  const testRows = tests.data?.rows ?? [];
  const histogram = new Map<number, { t: number; passed: number; failed: number }>();
  for (const row of testRows) {
    const bucket = Math.floor(Date.parse(row.at) / 86_400_000) * 86_400_000;
    if (!Number.isFinite(bucket)) continue;
    const item = histogram.get(bucket) ?? { t: bucket, passed: 0, failed: 0 };
    if (row.passed) item.passed++; else item.failed++;
    histogram.set(bucket, item);
  }
  return <div className="grid min-w-0 gap-3 xl:grid-cols-2">
    <ChartCard title="Project tokens · 7 days" description={`Fresh ${compact(totals?.freshInput)} · cached ${compact(totals?.cachedInput)} · output ${compact(totals?.output)} · reasoning ${compact(totals?.reasoning)}`}
      note="Session totals grouped by recorded start time. Reasoning may already be included in output."
      loading={usage.loading} unavailable={usage.unavailable} empty={!sessions.some(s => s.total !== undefined)}>
      <TimeAreaChart data={usage.data?.series ?? []} series={tokenSeries} bucketMs={usage.data?.window.bucketMs ?? 86_400_000} />
    </ChartCard>
    <ChartCard title="Tokens by agent session" description="Up to eight recorded sessions" loading={usage.loading} unavailable={usage.unavailable}
      empty={!sessions.some(s => s.total !== undefined)}>
      <HBarChart data={sessions.filter(s => s.total !== undefined).slice(0, 8).map(s => ({ ...s, name: (s.model ?? s.source) + " · " + s.id.slice(-6) }))} series={tokenSeries} />
    </ChartCard>
    <Panel title="Model and tool calls · 7 days">
      <p className="mb-2 text-sm text-muted">Model calls {compact(totals?.modelCalls)} · tool calls {compact(totals?.toolCalls)}. Unreported values appear as —.</p>
      <ul className="max-h-40 space-y-1 overflow-auto text-xs">{sessions.slice(0, 20).map(s => <li key={s.kind + s.id}>{s.model ?? s.source} · {s.id.slice(-8)} · {compact(s.modelCalls)} model / {compact(s.toolCalls)} tool</li>)}</ul>
    </Panel>
    <ChartCard title="Verification trends · 7 days" loading={tests.loading} unavailable={tests.unavailable} empty={!testRows.length}>
      <TimeBarChart data={[...histogram.values()].sort((a, b) => a.t - b.t)} bucketMs={86_400_000}
        series={[{ key: "passed", label: "Passed", color: "var(--color-ok)" }, { key: "failed", label: "Failed", color: "var(--color-bad)" }]} />
    </ChartCard>
    <Panel title="Blockers and recovery">
      <p className="mb-2 text-sm text-muted">{blockers.unavailable ?? (blockers.data ? `${blockers.data.incidents.length} recorded incidents · ${blockers.data.recoveries.length} recovery records` : "Loading records…")}</p>
      <ul className="max-h-48 space-y-1 overflow-auto text-xs">
        {blockers.data?.incidents.slice(0, 8).map((incident, index) => <li key={incident.at + index}>{new Date(incident.at).toLocaleString()} · {incident.state} · {incident.reason ?? incident.category}</li>)}
        {blockers.data?.recoveries.slice(0, 8).map((recovery, index) => <li key={recovery.at + index}>{new Date(recovery.at).toLocaleString()} · Recovery recorded · hash {recovery.specHashOk == null ? "unreported" : recovery.specHashOk ? "matched" : "mismatch"}</li>)}
      </ul>
    </Panel>
    <Panel title="Attributed resource sample">
      <p className="text-sm text-muted">{resources ? `${resources.processes} live worker launchers · ${resources.cpuPercent.toFixed(1)}% CPU · ${bytesCompact(resources.rssBytes)} RSS` : "No attributable resource sample available."}</p>
      {resources && <p className="mt-1 text-xs text-muted">Launcher processes only. Shared Hermes, child tools and host totals are excluded.</p>}
    </Panel>
  </div>;
}
