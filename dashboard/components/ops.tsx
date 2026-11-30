"use client";
/** Shared operations widgets used by Overview, Usage and Projects. */
import { ProjectLink } from "@/components/project-link";
import { CheckCircle2, GitCommit, XCircle } from "lucide-react";

import { ChartCard, Countdown, Ring, TimeAreaChart, TimeBarChart, TimeLineChart, compact } from "@/components/charts";
import { ProjectPicker } from "@/components/project-picker";
import { RangePicker, usePersistentParam } from "@/components/filters";
import { EmptyState } from "@/components/page";
import { Mono, Panel } from "@/components/source";
import { Badge } from "@/components/ui/badge";
import { useQueryParam } from "@/lib/api";
import { ago } from "@/lib/format";
import type { GitCommitStat, PlanMetric, QuotaWindowSnap, TestRow, UsagePayload } from "@/lib/metrics";

/** Range + project filters, stable across live updates (URL + localStorage). */
export function useFilters(defaultRange = "24h"): { range: string; setRange: (v: string) => void; project: string | null; toolbar: React.ReactNode } {
  const [range, setRange] = usePersistentParam("range", defaultRange);
  const project = useQueryParam("project");
  const toolbar = (
    <div className="flex flex-wrap items-center gap-2">
      <ProjectPicker param="project" value={project} label="Project" placeholder="All projects" />
      <RangePicker value={range} onChange={setRange} />
    </div>
  );
  return { range, setRange, project, toolbar };
}

interface QuotaWindowView { label: string; usedPercent: number | null; resetsAt: string | null }

export function quotaWindows(usage: UsagePayload | null): QuotaWindowView[] {
  const now = usage?.quotaNow as { available?: boolean; data?: { windows?: { label?: unknown; used_percent?: unknown; resets_at?: unknown }[] } } | undefined;
  if (now?.available === true && Array.isArray(now.data?.windows)) {
    return now.data.windows.map((w) => ({
      label: typeof w.label === "string" ? w.label : "window",
      usedPercent: typeof w.used_percent === "number" ? w.used_percent : null,
      resetsAt: typeof w.resets_at === "string" ? w.resets_at : null,
    }));
  }
  return (usage?.quota?.latest ?? []).map((q: QuotaWindowSnap) => ({ label: q.label, usedPercent: q.usedPercent, resetsAt: q.resetsAt }));
}

export function QuotaRings({ usage, loading }: { usage: UsagePayload | null; loading: boolean }): React.ReactElement {
  const windows = quotaWindows(usage);
  return (
    <ChartCard title="OpenCode Go quota" description="Provider-reported usage per window" note="From `hermes usage --provider opencode-go`. Claude and Codex do not expose subscription quota to FORCE." loading={loading} empty={windows.length === 0} emptyText="Quota is unavailable from the provider right now." height={windows.length > 2 ? 230 : 160}>
      <ul className="flex h-full flex-col justify-around gap-3">
        {windows.map((w) => (
          <li key={w.label}>
            <Ring value={w.usedPercent} label={w.label} tone={w.usedPercent === null ? undefined : w.usedPercent >= 90 ? "bad" : w.usedPercent >= 70 ? "warn" : "ok"}
              sub={w.resetsAt === null ? "Reset time unavailable" : <>Resets in <span className="text-fg"><Countdown to={w.resetsAt} /></span></>} />
          </li>
        ))}
      </ul>
    </ChartCard>
  );
}

export function TokenTrend({ usage, loading, unavailable, height = 240, bySource = false }: { usage: UsagePayload | null; loading: boolean; unavailable?: string | null; height?: number; bySource?: boolean }): React.ReactElement {
  const empty = usage !== null && (usage.totals.total ?? 0) === 0;
  return (
    <ChartCard
      title={bySource ? "Token consumption by source" : "Token consumption"}
      description={bySource ? "Claude, Codex and OpenCode Go (DeepSeek) per interval" : "Fresh input, cache reads and writes, and output per interval"}
      note="Interval consumption. Each session/run total is attributed to its start time (Hermes stores totals per session). Totals include fresh input, cache reads, reported cache writes, and output. Reasoning is included in output."
      loading={loading} unavailable={unavailable} empty={empty} height={height}
    >
      {usage !== null ? (
        bySource
          ? <TimeBarChart data={usage.series} bucketMs={usage.window.bucketMs} series={[
            { key: "src_opencode-go", label: "OpenCode Go", color: "var(--color-c2)" },
            { key: "src_codex", label: "Codex", color: "var(--color-c3)" },
            { key: "src_claude", label: "Claude", color: "var(--color-c5)" },
          ]} />
          : <TimeAreaChart data={usage.series} bucketMs={usage.window.bucketMs} series={[
            { key: "freshInput", label: "Fresh input", color: "var(--color-c1)" },
            { key: "cachedInput", label: "Cached input", color: "var(--color-c2)" },
            ...(usage.totals.cacheWrite === undefined ? [] : [{ key: "cacheWrite", label: "Cache writes", color: "var(--color-c3)" }]),
            { key: "output", label: "Output", color: "var(--color-c5)" },
          ]} />
      ) : null}
    </ChartCard>
  );
}

export function ConcurrencyChart({ usage, loading, unavailable, height = 200 }: { usage: UsagePayload | null; loading: boolean; unavailable?: string | null; height?: number }): React.ReactElement {
  const empty = usage !== null && usage.concurrency.every((c) => c.workers === 0 && c.orchestrators === 0);
  return (
    <ChartCard title="Concurrent agents" description="Peak simultaneous workers and orchestrators per interval" note="Sweep over Hermes session and orchestrator run intervals; open sessions run to now." loading={loading} unavailable={unavailable} empty={empty} height={height}>
      {usage !== null ? <TimeLineChart step data={usage.concurrency} bucketMs={usage.window.bucketMs} series={[
        { key: "workers", label: "DeepSeek workers", color: "var(--color-c2)" },
        { key: "orchestrators", label: "Orchestrators", color: "var(--color-c3)" },
      ]} /> : null}
    </ChartCard>
  );
}

export function CallsTrend({ usage, loading, height = 200 }: { usage: UsagePayload | null; loading: boolean; height?: number }): React.ReactElement {
  const empty = usage !== null && (usage.totals.modelCalls ?? 0) + (usage.totals.toolCalls ?? 0) === 0;
  return (
    <ChartCard title="Model and tool calls" description="Per interval, attributed to session start" loading={loading} empty={empty} height={height}>
      {usage !== null ? <TimeBarChart stacked={false} data={usage.series} bucketMs={usage.window.bucketMs} series={[
        { key: "modelCalls", label: "Model calls", color: "var(--color-c1)" },
        { key: "toolCalls", label: "Tool calls", color: "var(--color-c4)" },
      ]} /> : null}
    </ChartCard>
  );
}

export function ProjectProgressList({ plans, loading, unavailable }: { plans: PlanMetric[] | null; loading: boolean; unavailable?: string | null }): React.ReactElement {
  return (
    <ChartCard title="Implementation progress" description="Verified plan tasks and requirement coverage" note="From each project's persistent implementation plan. A requirement is covered when a verified task cites it." loading={loading} unavailable={unavailable} empty={plans !== null && plans.length === 0} emptyText="No project has a valid implementation plan yet." height={Math.max(120, (plans?.length ?? 1) * 74)}>
      <ul className="space-y-4">
        {(plans ?? []).map((p) => {
          const t = p.tasks === 0 ? 0 : (p.tasksVerified / p.tasks) * 100;
          const r = p.requirements === 0 ? 0 : (p.requirementsCovered / p.requirements) * 100;
          const current = p.phases.find((ph) => ph.state === "running") ?? p.phases.find((ph) => ph.state !== "verified");
          return (
            <li key={p.projectId} className="space-y-1.5">
              <div className="flex items-center justify-between gap-2 text-xs">
                <span className="min-w-0 break-words font-medium"><ProjectLink id={p.projectId}>{p.project}</ProjectLink></span>
                <span className="text-2xs text-muted">{current !== undefined ? <>phase <Mono>{current.id}</Mono></> : "all phases verified"}</span>
              </div>
              <Bar label="Tasks verified" value={p.tasksVerified} total={p.tasks} pctValue={t} color="ok" />
              <Bar label="Requirements covered" value={p.requirementsCovered} total={p.requirements} pctValue={r} color="accent" />
            </li>
          );
        })}
      </ul>
    </ChartCard>
  );
}

function Bar({ label, value, total, pctValue, color }: { label: string; value: number; total: number; pctValue: number; color: string }): React.ReactElement {
  return (
    <div className="grid grid-cols-[110px_1fr_70px] items-center gap-2 text-2xs">
      <span className="text-muted">{label}</span>
      <div className="h-1.5 overflow-hidden rounded-full bg-line" role="meter" aria-label={label} aria-valuenow={value} aria-valuemax={total}>
        <div className="force-progress h-full rounded-full" data-tone={color} style={{ width: `${pctValue}%` }} />
      </div>
      <span className="text-right font-mono text-fg">{value}/{total}</span>
    </div>
  );
}

export function CommitList({ commits, now, limit = 6 }: { commits: GitCommitStat[]; now: number; limit?: number }): React.ReactElement {
  if (commits.length === 0) return <EmptyState icon={GitCommit} title="No commits in this range" />;
  return (
    <ul className="divide-y divide-line">
      {commits.slice(0, limit).map((c) => (
        <li key={c.hash} className="flex min-w-0 items-center gap-2 py-1.5 text-xs">
          <GitCommit className="size-3.5 shrink-0 text-faint" aria-hidden="true" />
          <span className="min-w-0 flex-1 truncate text-fg" title={c.subject}>{c.subject}</span>
          {c.verified ? <Badge tone="ok">verified</Badge> : null}
          <span className="hidden shrink-0 font-mono text-2xs sm:inline"><span className="text-ok">+{compact(c.additions)}</span> <span className="text-bad">−{compact(c.deletions)}</span></span>
          <span className="w-16 shrink-0 text-right text-2xs text-faint">{ago(c.date, now)}</span>
        </li>
      ))}
    </ul>
  );
}

export function VerificationList({ rows, now, limit = 6 }: { rows: TestRow[]; now: number; limit?: number }): React.ReactElement {
  if (rows.length === 0) return <EmptyState icon={CheckCircle2} title="No FORCE verifications recorded">FORCE records verifications when an orchestrator hands a plan over for independent checks.</EmptyState>;
  return (
    <ul className="divide-y divide-line">
      {[...rows].reverse().slice(0, limit).map((r, i) => (
        <li key={`${r.at}-${i}`} className="flex min-w-0 items-center gap-2 py-1.5 text-xs">
          {r.passed ? <CheckCircle2 className="size-3.5 shrink-0 text-ok" aria-hidden="true" /> : <XCircle className="size-3.5 shrink-0 text-bad" aria-hidden="true" />}
          <span className="min-w-0 flex-1 truncate font-mono text-2xs text-fg" title={r.command}>{r.command}</span>
          <span className="hidden shrink-0 text-2xs text-muted sm:inline">{r.project}</span>
          <span className="w-16 shrink-0 text-right text-2xs text-faint">{ago(r.at, now)}</span>
        </li>
      ))}
    </ul>
  );
}

export function Section({ title, children, actions }: { title: string; children: React.ReactNode; actions?: React.ReactNode }): React.ReactElement {
  return (
    <section className="space-y-3">
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-xs font-semibold uppercase tracking-wider text-faint">{title}</h2>
        {actions}
      </div>
      {children}
    </section>
  );
}

export { Panel };
