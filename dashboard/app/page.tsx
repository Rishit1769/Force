"use client";

import { useApi, orUnavailable } from "@/lib/api";
import { ProjectActivityPanel, useActivity, useNow } from "@/components/agents";
import { Grid, PageHeader, Stat, Stack } from "@/components/page";
import { Mono, Panel, Source, SourceMeta, SrcGate, Time } from "@/components/source";
import { StateBadge } from "@/components/state";
import { QuotaBars } from "@/components/quota";
import { Badge } from "@/components/ui/badge";
import { Table, TBody, TD, TH, THead, TR, TableWrap } from "@/components/ui/table";
import { bytes, duration, num, percent } from "@/lib/format";
import type { OverviewPayload, Src, UsageWindow } from "@/lib/types";

function worstWindow(windows: UsageWindow[]): number | null {
  let worst: number | null = null;
  for (const window of windows) {
    const raw = window.used_percent ?? window.usedPercent ?? window.used_pct ?? window.percent;
    const value = percent(raw);
    if (value === null) continue;
    if (worst === null || value > worst) worst = value;
  }
  return worst;
}

export default function OverviewPage(): React.ReactElement {
  const state = useApi<Src<OverviewPayload>>("/api/overview", 5000);
  const activity = useActivity();
  const now = useNow();
  const liveProjects = activity.projects.filter((project) => project.run !== null && project.run.endedAt === null);
  const src = orUnavailable(state);
  const meta: { at: string | null; stale: boolean | undefined } =
    src !== null && src.available ? { at: src.at, stale: src.stale } : { at: null, stale: undefined };

  return (
    <>
      <PageHeader
        title="Overview"
        subtitle="GET /api/overview · polled every 5 s · SSE stream for liveness"
        actions={<SourceMeta at={meta.at} stale={meta.stale} />}
      />
      <SrcGate source={src}>
        {(data) => {
          const states = Object.entries(data.countsByState).sort((a, b) => a[0].localeCompare(b[0]));
          const total = states.reduce((acc, [, count]) => acc + count, 0);
          const worst = data.usage.available ? worstWindow(data.usage.data.windows) : null;
          return (
            <Stack>
              <Grid columns={4}>
                <Stat
                  label="Projects"
                  value={num(total)}
                  hint={states.map(([s, c]) => `${s} ${c}`).join(" · ") || "none registered"}
                />
                <Stat
                  label="Running orchestrators"
                  value={num(data.runningRuns.length)}
                  hint={data.runningRuns[0]?.id ?? "none open"}
                  tone={data.runningRuns.length > 0 ? "accent" : undefined}
                />
                <Stat
                  label="Active workers"
                  value={num(data.activeWorkerCount)}
                  hint="cwd inside a registered repo"
                  tone={data.activeWorkerCount > 0 ? "accent" : undefined}
                />
                <Stat
                  label="Quota (worst window)"
                  value={worst === null ? "—" : `${Math.round(worst)}%`}
                  hint={data.usage.available ? "opencode-go" : "usage unavailable"}
                  tone={worst === null ? undefined : worst >= 90 ? "bad" : worst > 70 ? "warn" : "ok"}
                />
              </Grid>

              <section aria-label="Live agent activity" className="space-y-3">
                <h2 className="text-xs font-semibold text-fg">
                  Live agent activity{" "}
                  <span className="font-normal text-muted">· orchestrators and DeepSeek workers, from recorded events only</span>
                </h2>
                {liveProjects.length === 0 ? (
                  <Panel title="No running project" description="Agent cards appear here while a force claude / force codex run is open.">
                    {activity.projects.filter((project) => project.run !== null).slice(0, 1).map((project) => (
                      <p key={project.id} className="text-2xs text-muted">
                        Latest: {project.name} · run {project.run?.id} ended {project.run?.endState ?? "unknown"}. See Orchestrators for history.
                      </p>
                    ))}
                  </Panel>
                ) : (
                  liveProjects.map((project) => <ProjectActivityPanel key={project.id} project={project} now={now} />)
                )}
              </section>

              <Grid columns={3}>
                <Panel
                  title="Projects by state"
                  description="registry counts"
                  {...meta}
                  isEmpty={states.length === 0}
                  empty="No projects registered yet."
                  bodyClassName="p-0"
                >
                  <TableWrap>
                    <Table>
                      <THead>
                        <TR>
                          <TH>State</TH>
                          <TH className="text-right">Count</TH>
                        </TR>
                      </THead>
                      <TBody>
                        {states.map(([state, count]) => (
                          <TR key={state}>
                            <TD>
                              <StateBadge state={state} />
                            </TD>
                            <TD className="dash-numeric text-right">{num(count)}</TD>
                          </TR>
                        ))}
                      </TBody>
                    </Table>
                  </TableWrap>
                </Panel>

                <Panel
                  title="Running orchestrators"
                  description="runs with ended_at IS NULL"
                  {...meta}
                  isEmpty={data.runningRuns.length === 0}
                  empty="No orchestrator run is currently open."
                  bodyClassName="p-0"
                >
                  <TableWrap>
                    <Table>
                      <THead>
                        <TR>
                          <TH>Run</TH>
                          <TH>Project</TH>
                          <TH>Started</TH>
                          <TH className="text-right">Elapsed</TH>
                        </TR>
                      </THead>
                      <TBody>
                        {data.runningRuns.map((run) => (
                          <TR key={run.id}>
                            <TD>
                              <Mono>{run.id}</Mono>
                            </TD>
                            <TD>
                              <Mono className="text-muted">{run.projectId}</Mono>
                            </TD>
                            <TD>
                              <Time value={run.startedAt} />
                            </TD>
                            <TD className="dash-numeric text-right">{duration(run.startedAt, null)}</TD>
                          </TR>
                        ))}
                      </TBody>
                    </Table>
                  </TableWrap>
                </Panel>

                <Source
                  title="Quota windows"
                  description="hermes usage --provider opencode-go"
                  source={data.usage}
                  isEmpty={(usage) => usage.windows.length === 0}
                  empty="No quota windows reported."
                >
                  {(usage) => <QuotaBars data={usage} />}
                </Source>

                <Source title="Health summary" description="binaries, local execution, registry" source={data.health}>
                  {(health) => {
                    const missing = health.versions.filter((item) => item.version === null);
                    return (
                      <div className="flex flex-col gap-1.5 text-xs">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <Badge tone={missing.length === 0 ? "ok" : "warn"}>
                            {health.versions.length - missing.length}/{health.versions.length} binaries
                          </Badge>
                          <Badge tone="neutral">local host</Badge>
                          <Badge tone={health.mainEnvPresent ? "ok" : "warn"}>.env</Badge>
                          {health.staleLocks.length > 0 ? (
                            <Badge tone="bad">{health.staleLocks.length} stale locks</Badge>
                          ) : null}
                        </div>
                        <div className="text-2xs text-muted">
                          FORCE db {bytes(health.forceDbSize)} ·{" "}
                          {health.collectorErrors.length === 0
                            ? "no collector errors"
                            : `${health.collectorErrors.length} collector errors`}
                        </div>
                        <ul className="flex flex-col gap-0.5 text-2xs text-muted">
                          {health.projects.length === 0 ? (
                            <li>No registered projects.</li>
                          ) : (
                            health.projects.map((project) => (
                              <li key={project.id} className="truncate">
                                {project.name}: {project.execution}
                              </li>
                            ))
                          )}
                        </ul>
                      </div>
                    );
                  }}
                </Source>

                <Panel
                  title="Latest collector errors"
                  description="collector_errors, newest 10"
                  {...meta}
                  isEmpty={data.latestErrors.length === 0}
                  empty="No collector errors recorded."
                  bodyClassName="p-0"
                >
                  <TableWrap>
                    <Table>
                      <THead>
                        <TR>
                          <TH>Source</TH>
                          <TH>Message</TH>
                          <TH className="text-right">At</TH>
                        </TR>
                      </THead>
                      <TBody>
                        {data.latestErrors.map((error, index) => (
                          <TR key={`${error.source}-${error.at}-${index}`}>
                            <TD>
                              <Mono>{error.source}</Mono>
                            </TD>
                            <TD className="max-w-64 truncate" title={error.message}>
                              {error.message}
                            </TD>
                            <TD className="text-right">
                              <Time value={error.at} />
                            </TD>
                          </TR>
                        ))}
                      </TBody>
                    </Table>
                  </TableWrap>
                </Panel>
              </Grid>
            </Stack>
          );
        }}
      </SrcGate>
    </>
  );
}
