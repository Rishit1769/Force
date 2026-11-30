"use client";

import { Bot, CheckCircle2, FolderGit2, Gauge, GitCommit, LayoutDashboard, ListChecks, ShieldCheck, Workflow } from "lucide-react";

import { useApi, orUnavailable } from "@/lib/api";
import { ProjectActivityPanel, useActivity, useNow } from "@/components/agents";
import { Sparkline, compact } from "@/components/charts";
import { CommitList, ConcurrencyChart, ProjectProgressList, QuotaRings, Section, TokenTrend, VerificationList, quotaWindows, useFilters } from "@/components/ops";
import { EmptyState, Grid, PageHeader, Stat } from "@/components/page";
import { Mono, Panel } from "@/components/source";
import { Badge } from "@/components/ui/badge";
import { Table, TBody, TD, TH, THead, TR, TableWrap } from "@/components/ui/table";
import { bytes, ago } from "@/lib/format";
import { useMetric, type GitPayload, type PlansPayload, type TestsPayload, type UsagePayload } from "@/lib/metrics";
import type { OverviewPayload, Src } from "@/lib/types";

export default function OverviewPage(): React.ReactElement {
  const { range, project, toolbar } = useFilters("24h");
  const overview = orUnavailable(useApi<Src<OverviewPayload>>("/api/overview", 10_000));
  const usage = useMetric<UsagePayload>("usage", { range, project });
  const plans = useMetric<PlansPayload>("plans", { project }, 60_000);
  const git = useMetric<GitPayload>("git", { range, project }, 60_000);
  const tests = useMetric<TestsPayload>("tests", { range: "all", project }, 60_000);
  const activity = useActivity(project);
  const now = useNow();

  const data = overview !== null && overview.available ? overview.data : null;
  const total = data === null ? 0 : Object.values(data.countsByState).reduce((a, b) => a + b, 0);
  const running = activity.projects.filter((p) => p.run !== null && p.run.endedAt === null);
  const planList = plans.data?.plans ?? null;
  const tasksVerified = planList?.reduce((n, p) => n + p.tasksVerified, 0) ?? null;
  const tasksTotal = planList?.reduce((n, p) => n + p.tasks, 0) ?? null;
  const reqCovered = planList?.reduce((n, p) => n + p.requirementsCovered, 0) ?? null;
  const reqTotal = planList?.reduce((n, p) => n + p.requirements, 0) ?? null;
  const windows = quotaWindows(usage.data);
  const worst = windows.reduce<number | null>((m, w) => (w.usedPercent === null ? m : m === null ? w.usedPercent : Math.max(m, w.usedPercent)), null);

  return (
    <>
      <PageHeader icon={LayoutDashboard} title="Overview" subtitle="Live operations across every registered project" actions={toolbar} />
      <div className="space-y-6">
        <Grid columns={4} className="xl:grid-cols-6">
          <Stat icon={FolderGit2} label="Projects" value={total} hint={running.length > 0 ? `${running.length} running` : "none running"} tone={running.length > 0 ? "accent" : undefined} />
          <Stat icon={Workflow} label="Orchestrators" value={data?.runningRuns.length ?? "—"} hint="running now" />
          <Stat icon={Bot} label="Active workers" value={data?.activeWorkerCount ?? "—"} hint={`peak ${Math.max(0, ...(usage.data?.concurrency.map((c) => c.workers) ?? [0]))} in range`}
            spark={usage.data !== null ? <Sparkline data={usage.data.concurrency as unknown as Record<string, number>[]} dataKey="workers" color="var(--color-c2)" /> : undefined} />
          <Stat icon={ListChecks} label="Tasks verified" value={tasksVerified === null ? "—" : `${tasksVerified}/${tasksTotal}`} hint="from implementation plans" tone="ok" />
          <Stat icon={CheckCircle2} label="Requirements" value={reqCovered === null ? "—" : `${reqCovered}/${reqTotal}`} hint="covered by verified tasks" />
          <Stat icon={Gauge} label="Tokens in range" value={compact(usage.data?.totals.total ?? null)} hint={worst === null ? "quota unavailable" : `quota worst window ${Math.round(worst)}%`}
            tone={worst !== null && worst >= 90 ? "bad" : undefined}
            spark={usage.data !== null ? <Sparkline data={usage.data.series as unknown as Record<string, number>[]} dataKey="total" /> : undefined} />
        </Grid>

        <div className="grid grid-cols-1 gap-3 xl:grid-cols-3">
          <div className="xl:col-span-2"><TokenTrend usage={usage.data} loading={usage.loading} unavailable={usage.unavailable} /></div>
          <QuotaRings usage={usage.data} loading={usage.loading} />
        </div>

        <div className="grid grid-cols-1 gap-3 xl:grid-cols-2">
          <ConcurrencyChart usage={usage.data} loading={usage.loading} />
          <ProjectProgressList plans={planList} loading={plans.loading} />
        </div>

        <Section title="Live agent activity">
          {running.length === 0 ? (
            <Panel title="No project is running">
              <EmptyState icon={Workflow} title="Agent cards appear while a force claude / force codex run is open">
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
