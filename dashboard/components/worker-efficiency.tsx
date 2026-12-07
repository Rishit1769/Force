"use client";

import { ChartCard, HBarChart, TimeLineChart, compact, pct } from "@/components/charts";
import { Grid, Stat } from "@/components/page";
import { Panel } from "@/components/source";
import { useMetric } from "@/lib/metrics";

interface Summary {
  attempts: number; measured: number; freshInput: number | null; cachedInput: number | null;
  cacheWrite: number | null; output: number | null; firstShare: number | null; wholeShare: number | null;
}
interface Group extends Summary { name: string; project?: string }
interface Attempt {
  id: string; project: string; projectName: string; domain: string; lane: string; task: string; mode: string;
  rotation: string | null; started: string; session: string | null; durationMs: number | null; verification: string;
  contextBefore: number | null; contextAfter: number | null;
  usage: { fresh: number | null; cached: number | null; written: number | null; output: number | null; reasoning: number | null;
    modelCalls: number | null; toolCalls: number | null } | null;
}
interface Payload {
  totals: Summary; fresh: number; resumed: number; unknown: number; reuseRate: number | null; verified: number;
  freshPerVerified: { value: number | null; measured: number }; allowancePerVerified: { value: number | null; measured: number };
  laneLocks?: { project: string; projectName: string; name: string; source: string | null; ownership: string | null;
    owner: { pid: number; group: number | null; task: string | null; run: string | null } | null;
    reason: string | null; eligibility: string | null }[];
  blockedTasks?: { project: string; projectName: string; task: string; lane: string | null; reason: string; status: string }[];
  byMode: Group[]; byDomain: Group[]; rotations: { name: string; count: number }[]; recent: Attempt[];
}

const shares = (value: number | null) => value === null ? "—" : pct(value * 100, 1);
const tokenSeries = [
  { key: "freshInput", label: "Fresh input", color: "var(--color-c1)" },
  { key: "cachedInput", label: "Cache reads", color: "var(--color-c2)" },
  { key: "cacheWrite", label: "Cache writes", color: "var(--color-c3)" },
  { key: "output", label: "Output", color: "var(--color-c5)" },
];

export function WorkerEfficiency({ project, range = "7d" }: { project?: string | null; range?: string }) {
  const metric = useMetric<Payload>("worker-tasks", { project, range });
  const data = metric.data;
  return <Panel title="Worker lane efficiency" description="Task-boundary measurements from the domain launcher. Historical session totals are reported separately.">
    {!!data?.blockedTasks?.length && <ul aria-label="Worker task blockers" className="mb-3 space-y-2 text-sm">
      {data.blockedTasks.map(row => <li key={row.project + "/" + row.task}>
        <strong>{row.status} · {row.projectName} / {row.task}</strong>
        <div className="text-muted">{row.lane && row.lane + " · "}{row.reason}</div>
      </li>)}
    </ul>}
    {!!data?.laneLocks?.length && <ul aria-label="Worker lock ownership" className="mb-3 space-y-2 text-sm">
      {data.laneLocks.map(row => <li key={row.project + "/" + row.name + "/" + row.source}>
        <strong>{row.projectName} / {row.name} · {row.source} lock</strong>
        <div className="text-muted">Owner {row.ownership}
          {row.owner && ` · PID ${row.owner.pid}${row.owner.group ? ` · group ${row.owner.group}` : ""}${row.owner.task ? ` · ${row.owner.task}` : ""}${row.owner.run ? ` · ${row.owner.run}` : ""}`}
          {row.reason && " · " + row.reason}{row.eligibility && " · Recovery " + row.eligibility}
        </div>
      </li>)}
    </ul>}
    {metric.loading ? <p className="text-sm text-muted">Reading task measurements…</p> :
      metric.unavailable ? <p className="text-sm text-muted">{metric.unavailable}</p> :
      !data?.totals.attempts ? <p className="text-sm text-muted">No domain worker tasks recorded in this window. Measurements begin with a new FORCE run using domain lanes.</p> :
      <div className="space-y-4">
        <Grid columns={4}>
          <Stat label="Fresh / resumed" value={data.fresh + " / " + data.resumed} hint={data.unknown + " unconfirmed"} />
          <Stat label="Lane reuse" value={shares(data.reuseRate)} hint="Of classified task attempts" />
          <Stat label="First-request cache read" value={shares(data.totals.firstShare)} />
          <Stat label="Whole-task cache read" value={shares(data.totals.wholeShare)} />
          <Stat label="Cache-write tokens" value={compact(data.totals.cacheWrite)} hint="Recorded values only" />
          <Stat label="Fresh input / verified task" value={compact(data.freshPerVerified.value)} hint={data.freshPerVerified.measured + " measured in this window"} />
          <Stat label="Go allowance / verified task" value={data.allowancePerVerified.value === null ? "Unreported" : "$" + data.allowancePerVerified.value.toFixed(4)} hint="Provider-reported only" />
          <Stat label="Verified in plan" value={String(data.verified)} hint={data.totals.measured + " task attempts with fresh-token evidence"} />
        </Grid>
        <div className="grid min-w-0 gap-3 xl:grid-cols-2">
          <ChartCard title="Per-domain tokens" description="Measured task deltas, up to eight domains"
            empty={!data.byDomain.some(row => row.measured > 0)}>
            <HBarChart data={data.byDomain.slice(0, 8).map(row => ({ ...row,
              name: project ? row.name : (data.recent.find(attempt => attempt.project === row.project)?.projectName ?? row.project) + " / " + row.name }))} series={tokenSeries} />
          </ChartCard>
          <ChartCard title="Fresh vs. resumed" description="Mean tokens per measured attempt by mode"
            empty={!data.byMode.some(row => row.measured > 0)}>
            <HBarChart data={data.byMode.filter(row => row.measured > 0).map(row => ({
              name: row.name + " (" + row.measured + ")", freshInput: row.freshInput === null ? null : row.freshInput / row.measured,
              cachedInput: row.cachedInput === null ? null : row.cachedInput / row.measured,
              output: row.output === null ? null : row.output / row.measured,
            }))} series={tokenSeries.filter(series => series.key !== "cacheWrite")} />
          </ChartCard>
          <LaneGrowth records={data.recent} />
          <ChartCard title="Session starts and rotations" empty={!data.rotations.length}>
            <HBarChart data={data.rotations} series={[{ key: "count", label: "Starts", color: "var(--color-c2)" }]} />
          </ChartCard>
        </div>
        <details>
          <summary className="cursor-pointer text-sm text-accent">Recent task measurements</summary>
          <div className="mt-2 overflow-x-auto">
            <table className="min-w-max text-left text-xs">
              <thead><tr>{["Task", "Lane / session", "Mode", "Duration", "Fresh / read / write", "Output / reasoning", "Model / tool calls", "Verification"].map(label =>
                <th key={label} className="border-b border-line p-2">{label}</th>)}</tr></thead>
              <tbody>{data.recent.map(row => <tr key={row.id} className="border-b border-line">
                <td className="p-2">{row.projectName} · {row.task}</td>
                <td className="p-2" title={row.session ?? undefined}>{row.lane} · {row.session?.slice(-8) ?? "—"}</td>
                <td className="p-2" title={row.rotation ?? undefined}>{row.mode}</td>
                <td className="p-2">{row.durationMs === null ? "—" : Math.round(row.durationMs / 1000) + "s"}</td>
                <td className="p-2">{compact(row.usage?.fresh)} / {compact(row.usage?.cached)} / {compact(row.usage?.written)}</td>
                <td className="p-2">{compact(row.usage?.output)} / {compact(row.usage?.reasoning)}</td>
                <td className="p-2">{compact(row.usage?.modelCalls)} / {compact(row.usage?.toolCalls)}</td>
                <td className="p-2">{row.verification}</td>
              </tr>)}</tbody>
            </table>
          </div>
        </details>
      </div>}
  </Panel>;
}

function LaneGrowth({ records }: { records: Attempt[] }) {
  const names = [...new Set(records.filter(row => row.contextAfter !== null).map(row => row.projectName + " / " + row.lane))].slice(0, 5);
  const points: Record<string, number>[] = [];
  for (const row of [...records].reverse()) {
    const k = names.indexOf(row.projectName + " / " + row.lane);
    if (row.contextAfter !== null && k >= 0) points.push({ t: Date.parse(row.started) + (row.durationMs ?? 0), ["lane" + k]: row.contextAfter });
  }
  return <ChartCard title="Lane context growth" description="Recorded prompt anchor after each attempt"
    empty={!points.length}>
    <TimeLineChart data={points} bucketMs={60_000} series={names.map((label, index) => ({ key: "lane" + index, label }))} />
  </ChartCard>;
}
