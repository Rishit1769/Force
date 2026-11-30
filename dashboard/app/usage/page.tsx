"use client";
import { WorkerEfficiency } from "@/components/worker-efficiency";
import { ProjectLink } from "@/components/project-link";

import { useMemo, useState } from "react";
import { Coins, Database, Gauge, Layers, PhoneCall, Sparkles, Wrench } from "lucide-react";

import { ChartCard, Countdown, DonutChart, HBarChart, TimeLineChart, compact, pct } from "@/components/charts";
import { SelectFilter, usePersistentParam } from "@/components/filters";
import { CallsTrend, QuotaRings, TokenTrend, quotaWindows, useFilters } from "@/components/ops";
import { Grid, PageHeader, Stat } from "@/components/page";
import { Mono, Panel } from "@/components/source";
import { Badge } from "@/components/ui/badge";
import { Table, TBody, TD, TH, THead, TR, TableWrap } from "@/components/ui/table";
import { duration } from "@/lib/format";
import { useMetric, type NamedTokenRow, type UsagePayload } from "@/lib/metrics";
import { useNow } from "@/components/agents";

const SOURCE_LABEL: Record<string, string> = { "opencode-go": "OpenCode Go (DeepSeek)", codex: "Codex", claude: "Claude" };
const SOURCE_COLOR: Record<string, string> = { "opencode-go": "var(--color-c2)", codex: "var(--color-c3)", claude: "var(--color-c5)" };

type SortKey = "start" | "total" | "freshInput" | "cachedInput" | "output" | "modelCalls";

export default function UsagePage(): React.ReactElement {
  const { range, project, toolbar } = useFilters("24h");
  const [source, setSource] = usePersistentParam("source", "all");
  const [kind, setKind] = usePersistentParam("kind", "all");
  const [model, setModel] = usePersistentParam("model", "all");
  const [provider, setProvider] = usePersistentParam("provider", "all");
  const usage = useMetric<UsagePayload>("usage", { range, project, source, kind, model, provider });
  const now = useNow();
  const [sort, setSort] = useState<SortKey>("start");
  const u = usage.data;
  const t = u?.totals ?? {};
  const prompt = (t.freshInput ?? 0) + (t.cachedInput ?? 0) + (t.cacheWrite ?? 0);
  const rate = useMemo(() => (u === null ? [] : u.series.map((row) => ({ t: row.t, perHour: ((row.total ?? 0) / u.window.bucketMs) * 3600_000 }))), [u]);
  const sessions = useMemo(() => {
    const list = [...(u?.sessions ?? [])];
    list.sort((a, b) => (sort === "start" ? Date.parse(b.start) - Date.parse(a.start) : (Number(b[sort] ?? 0) - Number(a[sort] ?? 0))));
    return list.slice(0, 60);
  }, [u, sort]);
  const windows = quotaWindows(u);
  const quotaLabels = [...new Set((u?.quota?.series ?? []).flatMap((row) => Object.keys(row).filter((k) => k !== "t")))];
  const breakdown = (rows: NamedTokenRow[]): Record<string, unknown>[] => rows.slice(0, 8).map((r) => ({ name: SOURCE_LABEL[r.name] ?? r.name, freshInput: r.freshInput ?? 0, cachedInput: r.cachedInput ?? 0, cacheWrite: r.cacheWrite, output: r.output ?? 0 }));
  const tokenSeries = [
    { key: "freshInput", label: "Fresh input", color: "var(--color-c1)" },
    { key: "cachedInput", label: "Cached input", color: "var(--color-c2)" },
    { key: "cacheWrite", label: "Cache writes", color: "var(--color-c3)" },
    { key: "output", label: "Output", color: "var(--color-c5)" },
  ];

  const filters = (
    <div className="flex flex-wrap items-center gap-2">
      <SelectFilter label="Source" value={source} onChange={setSource} options={[{ value: "all", label: "All sources" }, { value: "opencode-go", label: "OpenCode Go" }, { value: "codex", label: "Codex" }, { value: "claude", label: "Claude" }]} />
      <SelectFilter label="Agent" value={kind} onChange={setKind} options={[{ value: "all", label: "Workers + orchestrators" }, { value: "worker", label: "Workers" }, { value: "orchestrator", label: "Orchestrators" }]} />
      <SelectFilter label="Model" value={model} onChange={setModel} options={[{ value: "all", label: "All models" }, ...(u?.facets.models ?? []).map((m) => ({ value: m, label: m }))]} />
      <SelectFilter label="Provider" value={provider} onChange={setProvider} options={[{ value: "all", label: "All providers" }, ...(u?.facets.providers ?? []).map((m) => ({ value: m, label: m }))]} />
    </div>
  );

  return (
    <>
      <PageHeader icon={Gauge} title="Usage" subtitle="Token consumption, model activity and subscription quota" actions={toolbar} />
      <div className="mb-4">{filters}</div>
      <div className="space-y-6">
        <Grid columns={4} className="min-[1700px]:grid-cols-8">
          <Stat icon={Coins} label="Total tokens" value={compact(t.total ?? null)} hint="fresh + reads + writes + output" />
          <Stat icon={Layers} label="Fresh input" value={compact(t.freshInput ?? null)} />
          <Stat icon={Database} label="Cached input" value={compact(t.cachedInput ?? null)} hint={prompt > 0 ? `${pct(((t.cachedInput ?? 0) / prompt) * 100)} of prompt tokens` : undefined} tone="accent" />
          <Stat label="Cache writes" value={compact(t.cacheWrite)} />
          <Stat icon={Sparkles} label="Output" value={compact(t.output ?? null)} hint={t.reasoning ? `${compact(t.reasoning)} reasoning (included)` : undefined} />
          <Stat icon={PhoneCall} label="Model calls" value={compact(t.modelCalls ?? null)} />
          <Stat icon={Wrench} label="Tool calls" value={compact(t.toolCalls ?? null)} />
          <Stat label="Sessions" value={compact(t.sessions ?? null)} hint={(u?.unreported.length ?? 0) > 0 ? `${u?.unreported.length} not reported yet` : "with reported usage"} />
        </Grid>

        <WorkerEfficiency project={project} range={range} />

        <div className="grid grid-cols-1 gap-3 xl:grid-cols-3">
          <div className="xl:col-span-2"><TokenTrend usage={u} loading={usage.loading} unavailable={usage.unavailable} height={260} /></div>
          <ChartCard title="Source comparison" description="Claude vs Codex vs OpenCode Go" note="Only sources that report usage appear. Codex reports usage when a turn completes; Claude in its final result." loading={usage.loading} empty={(u?.bySource.length ?? 0) === 0} height={260}>
            {u !== null ? <DonutChart centerLabel="tokens" data={u.bySource.map((s) => ({ name: SOURCE_LABEL[s.name] ?? s.name, value: s.total ?? 0, color: SOURCE_COLOR[s.name] }))} /> : null}
          </ChartCard>
        </div>

        <div className="grid grid-cols-1 gap-3 xl:grid-cols-2">
          <TokenTrend usage={u} loading={usage.loading} bySource height={220} />
          <ChartCard title="Usage rate" description="Tokens per hour, per interval" loading={usage.loading} empty={(t.total ?? 0) === 0} height={220}>
            {u !== null ? <TimeLineChart data={rate} bucketMs={u.window.bucketMs} series={[{ key: "perHour", label: "Tokens / hour", color: "var(--color-c1)" }]} /> : null}
          </ChartCard>
        </div>

        <div className="grid grid-cols-1 gap-3 xl:grid-cols-2">
          <CallsTrend usage={u} loading={usage.loading} height={220} />
          <ChartCard title="Cache efficiency" description="Cached share of prompt tokens, by source" note="cache reads ÷ (fresh + reads + reported writes). Hermes reports input excluding cache reads; Codex reports cached input as part of input (subtracted once); Claude reports cache reads separately." loading={usage.loading} empty={(u?.cache.length ?? 0) === 0} height={220}>
            <ul className="flex h-full flex-col justify-center gap-4">
              {(u?.cache ?? []).map((c) => (
                <li key={c.name}>
                  <div className="flex justify-between text-xs"><span className="text-muted">{SOURCE_LABEL[c.name] ?? c.name}</span><span className="font-mono text-fg">{c.ratio === null ? "not reported" : pct(c.ratio * 100, 1)}</span></div>
                  <div className="mt-1.5 h-2 overflow-hidden rounded-full bg-line"><div className="h-full rounded-full" style={{ width: `${(c.ratio ?? 0) * 100}%`, background: SOURCE_COLOR[c.name] ?? "var(--color-c1)" }} /></div>
                </li>
              ))}
            </ul>
          </ChartCard>
        </div>

        <div className="grid grid-cols-1 gap-3 md:grid-cols-2 2xl:grid-cols-4">
          {([["By project", u?.byProject], ["By model", u?.byModel], ["By provider", u?.byProvider], ["Workers vs orchestrators", u?.byKind]] as const).map(([title, rows]) => (
            <ChartCard key={title} title={title} loading={usage.loading} empty={(rows?.length ?? 0) === 0} height={Math.max(140, Math.min(8, rows?.length ?? 1) * 34 + 40)}>
              {rows !== undefined ? <HBarChart data={breakdown(rows as NamedTokenRow[])} series={tokenSeries} /> : null}
            </ChartCard>
          ))}
        </div>

        <div className="grid grid-cols-1 gap-3 xl:grid-cols-3">
          <QuotaRings usage={u} loading={usage.loading} />
          <ChartCard className="xl:col-span-2" title="Quota history" description="Provider-reported % used per window" note="Snapshots by the FORCE telemetry collector every 5 minutes, starting when it began running. Nothing is estimated from tokens."
            loading={usage.loading} empty={(u?.quota?.series.length ?? 0) === 0}
            emptyText={u?.quota === null ? "The telemetry collector has not recorded quota yet." : "No quota snapshots in this range yet."} height={230}>
            {u !== null && u.quota !== null ? <TimeLineChart data={u.quota.series} bucketMs={u.window.bucketMs} domain={[0, 100]} format={(v) => `${Math.round(v)}%`} series={quotaLabels.map((label, i) => ({ key: label, label, color: ["var(--color-c1)", "var(--color-c5)", "var(--color-c7)"][i % 3] }))} /> : null}
          </ChartCard>
        </div>
        {windows.length > 0 ? (
          <Panel title="Quota reset schedule" description="OpenCode Go windows · Claude and Codex subscription quota is not exposed to FORCE">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              {windows.map((w) => (
                <div key={w.label} className="rounded-md border border-line bg-panel-2 px-3 py-2">
                  <div className="text-2xs text-muted">{w.label}</div>
                  <div className="font-mono text-lg font-semibold text-fg">{w.usedPercent === null ? "—" : `${w.usedPercent}%`}<span className="ml-1 text-2xs font-normal text-muted">used</span></div>
                  <div className="text-2xs text-muted">resets in <span className="text-fg"><Countdown to={w.resetsAt} /></span>{w.resetsAt !== null ? ` · ${new Date(w.resetsAt).toLocaleString()}` : ""}</div>
                </div>
              ))}
            </div>
          </Panel>
        ) : null}

        <Panel title="Per-session breakdown" description={`Newest or largest ${sessions.length} sessions in range · click a column to sort`} bodyClassName="p-0" isEmpty={!usage.loading && sessions.length === 0} empty="No sessions with reported usage in this range.">
          <TableWrap>
            <Table>
              <THead>
                <TR>
                  <TH>Session</TH><TH>Source</TH><TH>Project</TH>
                  {([["start", "Started"], ["total", "Total"], ["freshInput", "Fresh"], ["cachedInput", "Cached"], ["output", "Output"], ["modelCalls", "Calls"]] as [SortKey, string][]).map(([key, label]) => (
                    <TH key={key} className={key === "start" ? undefined : "text-right"}>
                      <button type="button" className={sort === key ? "text-fg" : "text-muted hover:text-fg"} onClick={() => setSort(key)} aria-pressed={sort === key}>{label}{sort === key ? " ↓" : ""}</button>
                    </TH>
                  ))}
                  <TH className="text-right">Duration</TH>
                </TR>
              </THead>
              <TBody>
                {sessions.map((s) => (
                  <TR key={s.id}>
                    <TD className="max-w-48 truncate"><Mono title={s.id}>{s.kind === "worker" ? s.id.slice(0, 18) : s.label}</Mono></TD>
                    <TD><Badge tone="neutral">{SOURCE_LABEL[s.source] ?? s.source}</Badge></TD>
                    <TD className="text-muted"><ProjectLink id={s.projectId}>{s.project ?? s.projectId ?? "—"}</ProjectLink></TD>
                    <TD className="text-muted">{new Date(s.start).toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })}</TD>
                    <TD className="text-right font-mono">{compact(s.total ?? 0)}</TD>
                    <TD className="text-right font-mono text-muted">{compact(s.freshInput ?? 0)}</TD>
                    <TD className="text-right font-mono text-muted">{compact(s.cachedInput ?? 0)}</TD>
                    <TD className="text-right font-mono text-muted">{compact(s.output ?? 0)}</TD>
                    <TD className="text-right font-mono text-muted">{s.modelCalls ?? "—"}</TD>
                    <TD className="text-right text-muted">{duration(s.start, s.end, now)}</TD>
                  </TR>
                ))}
              </TBody>
            </Table>
          </TableWrap>
        </Panel>
      </div>
    </>
  );
}
