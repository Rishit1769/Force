"use client";

import { Activity, Bot, Cpu, MemoryStick, FolderGit2, Gauge, GitCommit, LayoutDashboard, ListChecks, ShieldCheck, Workflow } from "lucide-react";

import { useApi, orUnavailable } from "@/lib/api";
import { ProjectActivityPanel, useActivity, useNow } from "@/components/agents";
import { Sparkline, bytesCompact, compact, pct } from "@/components/charts";
import { CommitList, ConcurrencyChart, ProjectProgressList, QuotaRings, Section, TokenTrend, VerificationList, quotaWindows, useFilters } from "@/components/ops";
import { EmptyState, Grid, PageHeader, Stat } from "@/components/page";
import { Mono, Panel } from "@/components/source";
import { Badge } from "@/components/ui/badge";
import { Table, TBody, TD, TH, THead, TR, TableWrap } from "@/components/ui/table";
import { bytes, ago } from "@/lib/format";
import { useMetric, type GitPayload, type PlansPayload, type TestsPayload, type SystemPayload, type UsagePayload } from "@/lib/metrics";
import type { OverviewPayload, Src } from "@/lib/types";

export default function OverviewPage(): React.ReactElement {
  const { range, project, toolbar } = useFilters("24h");
  const overview = orUnavailable(useApi<Src<OverviewPayload>>("/api/overview", 10_000));
  const usage = useMetric<UsagePayload>("usage", { range, project });
  const plans = useMetric<PlansPayload>("plans", { project }, 60_000);
  const git = useMetric<GitPayload>("git", { range, project }, 60_000);
  const tests = useMetric<TestsPayload>("tests", { range: "all", project }, 60_000);
  const system = useMetric<SystemPayload>("system", { range: "1h" }, 30_000);
  const activity = useActivity(project);
  const now = useNow();

  const data = overview !== null && overview.available ? overview.data : null;
  const total = data === null ? null : Object.values(data.countsByState).reduce((a, b) => a + b, 0);
  const running = activity.projects.filter((p) => p.run !== null && p.run.endedAt === null);
  const planList = plans.data?.plans ?? null;
  const tasksVerified = planList?.reduce((n, p) => n + p.tasksVerified, 0) ?? null;
  const tasksTotal = planList?.reduce((n, p) => n + p.tasks, 0) ?? null;
  const reqCovered = planList?.reduce((n, p) => n + p.requirementsCovered, 0) ?? null;
  const reqTotal = planList?.reduce((n, p) => n + p.requirements, 0) ?? null;
  const runningTotal = data === null ? null : new Set(data.runningRuns.map(run => run.projectId)).size;
  const peakWorkers = usage.data === null ? null : Math.max(0, ...usage.data.concurrency.map(sample => sample.workers));
  const telemetry = system.data?.telemetry.available ? system.data.telemetry : null;
  const memory = telemetry?.memUsed.at(-1)?.host;
  const cpu = telemetry?.cpu.at(-1)?.host;
  const windows = quotaWindows(usage.data);
  const worst = windows.reduce<number | null>((m, w) => (w.usedPercent === null ? m : m === null ? w.usedPercent : Math.max(m, w.usedPercent)), null);

  return (
    <>
      <PageHeader icon={LayoutDashboard} title="Overview" subtitle="Live operations across every registered project" actions={toolbar} />
      <div className="space-y-5">
        <Grid columns={4} className="sm:grid-cols-3 lg:grid-cols-3 xl:grid-cols-6">
          <Stat icon={FolderGit2} label="Total projects" value={total ?? "—"} hint="Registered with FORCE" />
          <Stat icon={Activity} label="Running projects" value={runningTotal ?? "—"} hint="Projects with an open run" tone="accent" />
          <Stat icon={Workflow} label="Orchestrators" value={data?.runningRuns.length ?? "—"} hint="Open orchestrator runs" />
          <Stat icon={Bot} label="Active workers" value={data?.activeWorkerCount ?? "—"} hint={peakWorkers === null ? "Peak unavailable" : `Peak ${peakWorkers} in range`}
            spark={usage.data !== null ? <Sparkline data={usage.data.concurrency} dataKey="workers" color="var(--color-c2)" /> : undefined} />
          <Stat icon={ListChecks} label="Tasks verified" value={tasksVerified === null ? "—" : `${tasksVerified}/${tasksTotal}`}
            hint={reqCovered === null ? "Plan coverage unavailable" : `${reqCovered}/${reqTotal} requirements covered`} tone="ok" />
          <Stat icon={Gauge} label="Tokens in range" value={compact(usage.data?.totals.total)} hint={worst === null ? "Quota unavailable" : `Highest quota window ${Math.round(worst)}%`}
            tone={worst !== null && worst >= 90 ? "bad" : undefined}
            spark={usage.data !== null ? <Sparkline data={usage.data.series} dataKey="total" /> : undefined} />
        </Grid>

        <div className="grid min-w-0 grid-cols-1 gap-4 xl:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
          <TokenTrend usage={usage.data} loading={usage.loading} unavailable={usage.unavailable} height={248} />
          <QuotaRings usage={usage.data} loading={usage.loading} />
        </div>

        <div className="grid min-w-0 grid-cols-1 gap-4 xl:grid-cols-2">
          <ProjectProgressList plans={planList} loading={plans.loading} unavailable={plans.unavailable} />
          <Panel title="System resources" description="Latest collector sample" unavailable={system.unavailable ?? (system.data?.telemetry.available === false ? system.data.telemetry.reason : null)}>
            <div className="divide-y divide-line">
              <Resource icon={Cpu} label="Host CPU" value={pct(cpu)} samples={telemetry?.cpu} colour="var(--color-c1)" />
              <Resource icon={MemoryStick} label="Host memory" value={bytesCompact(memory)} samples={telemetry?.memUsed} colour="var(--color-c2)" />
            </div>
          </Panel>
        </div>

        <ConcurrencyChart usage={usage.data} loading={usage.loading} unavailable={usage.unavailable} />

        <Section title="Recent agent activity">
          {running.length === 0 ? (
            <Panel title="No project is running">
              <EmptyState icon={Workflow} title="No active orchestration runs">
                {activity.projects.find((p) => p.run !== null)?.run !== undefined
                  ? `Latest run ended ${ago(activity.projects.find((p) => p.run !== null)?.run?.endedAt ?? null, now)}. History is on Orchestrators and Workers.`
                  : undefined}
              </EmptyState>
            </Panel>
          ) : running.map((p) => <ProjectActivityPanel key={p.id} project={p} now={now} />)}
        </Section>

        <div className="grid grid-cols-1 gap-3 xl:grid-cols-2">
          <Panel title="Recent commits" description="Across registered repositories · verified = cited by a verified plan task" actions={<GitCommit className="size-4 text-faint" aria-hidden="true" />}>
            {git.data !== null ? <CommitList commits={git.data.commits} now={now} /> : <p className="text-2xs text-muted">{git.unavailable ?? "Loading…"}</p>}
          </Panel>
          <Panel title="Verification results" description="FORCE independent checks, newest first" actions={<ShieldCheck className="size-4 text-faint" aria-hidden="true" />}>
            {tests.data !== null ? <VerificationList rows={tests.data.rows} now={now} /> : <p className="text-2xs text-muted">{tests.unavailable ?? "Loading…"}</p>}
          </Panel>
        </div>

        <div className="grid grid-cols-1 gap-3 xl:grid-cols-2">
          <Panel title="System health" description="Binaries, execution mode and registry">
            {data === null ? <p className="text-2xs text-muted">{overview !== null && !overview.available ? overview.reason : "Loading…"}</p> : data.health.available ? (() => {
              const health = data.health.data;
              const missing = health.versions.filter((item) => item.version === null);
              return (
                <div className="space-y-2 text-xs">
                  <div className="flex flex-wrap gap-1.5">
                    <Badge tone={missing.length === 0 ? "ok" : "warn"}>{health.versions.length - missing.length}/{health.versions.length} binaries</Badge>
                    <Badge tone="neutral">local host execution</Badge>
                    <Badge tone={health.mainEnvPresent ? "ok" : "warn"}>Hermes .env {health.mainEnvPresent ? "present" : "missing"}</Badge>
                    {health.staleLocks.length > 0 ? <Badge tone="bad">{health.staleLocks.length} stale locks</Badge> : null}
                  </div>
                  <p className="text-2xs text-muted">FORCE registry {bytes(health.forceDbSize)} · {health.collectorErrors.length === 0 ? "no collector errors" : `${health.collectorErrors.length} collector errors`}</p>
                  <ul className="grid grid-cols-1 gap-x-4 text-2xs text-muted sm:grid-cols-2">
                    {health.versions.map((v) => <li key={v.name} className="truncate"><span className="text-fg">{v.name}</span> · {v.version ?? "missing"}</li>)}
                  </ul>
                </div>
              );
            })() : <p className="text-2xs text-muted">{data.health.reason}</p>}
          </Panel>
          <Panel title="Latest collector errors" description="Newest 10" isEmpty={data !== null && data.latestErrors.length === 0} empty="No collector errors recorded." bodyClassName="p-0">
            {data !== null && data.latestErrors.length > 0 ? (
              <TableWrap>
                <Table>
                  <THead><TR><TH>Source</TH><TH>Message</TH><TH className="text-right">When</TH></TR></THead>
                  <TBody>
                    {data.latestErrors.map((error, index) => (
                      <TR key={`${error.source}-${error.at}-${index}`}>
                        <TD><Mono>{error.source}</Mono></TD>
                        <TD className="max-w-80 truncate" title={error.message}>{error.message}</TD>
                        <TD className="text-right text-muted">{ago(error.at, now)}</TD>
                      </TR>
                    ))}
                  </TBody>
                </Table>
              </TableWrap>
            ) : null}
          </Panel>
        </div>
      </div>
    </>
  );
}

function Resource({ icon: Icon, label, value, samples, colour }: {
  icon: typeof Cpu;
  label: string;
  value: string;
  samples?: Record<string, number>[];
  colour: string;
}): React.ReactElement {
  return (
    <div className="flex items-center gap-3 py-3">
      <span className="grid size-9 shrink-0 place-items-center rounded-xl bg-accent/10 text-accent"><Icon className="size-4" aria-hidden="true" /></span>
      <div className="shrink-0">
        <div className="text-xs text-muted">{label}</div>
        <div className="dash-numeric text-lg font-semibold tracking-tight">{value}</div>
      </div>
      {samples && samples.length > 1 && <div className="ml-auto h-9 w-2/5 min-w-0"><Sparkline data={samples} dataKey="host" color={colour} /></div>}
    </div>
  );
}
