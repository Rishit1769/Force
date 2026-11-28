"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { getJson, orUnavailable, setQueryParam, useApi, useQueryParam } from "@/lib/api";
import { useStreamContext } from "@/components/stream-provider";
import { Grid, PageHeader, Stack } from "@/components/page";
import { Kv, Mono, Panel, Source, SourceMeta, SrcGate, Time } from "@/components/source";
import { ExitBadge, StateBadge } from "@/components/state";
import { ProjectPicker } from "@/components/project-picker";
import { LogPane } from "@/components/log-pane";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Tabs } from "@/components/ui/tabs";
import { Table, TBody, TD, TH, THead, TR, TableWrap } from "@/components/ui/table";
import { ago, duration, splitLines } from "@/lib/format";
import type { Project, ProjectDetail, Run, RunDetail, Src } from "@/lib/types";

type NamedRun = Run & { projectName: string };

interface AllRuns {
  runs: NamedRun[];
  at: string | null;
  error: string | null;
  loading: boolean;
}

/** `/api/projects/:id` per project: the API has no global run list route. */
function useAllRuns(projectIds: string[]): AllRuns {
  const [state, setState] = useState<AllRuns>({ runs: [], at: null, error: null, loading: true });
  const key = projectIds.join(",");

  useEffect(() => {
    if (projectIds.length === 0) {
      setState({ runs: [], at: null, error: null, loading: false });
      return;
    }
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const read = async (): Promise<void> => {
      try {
        const results = await Promise.all(
          projectIds.map(async (id) => ({
            id,
            detail: await getJson<Src<ProjectDetail>>(`/api/projects/${encodeURIComponent(id)}`),
          })),
        );
        if (cancelled) return;
        const runs: NamedRun[] = [];
        let failure: string | null = null;
        for (const { detail } of results) {
          if (!detail.available) {
            failure = detail.reason;
            continue;
          }
          for (const run of detail.data.runs) {
            runs.push({ ...run, projectName: detail.data.project.name });
          }
        }
        runs.sort((a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt));
        setState({ runs, at: new Date().toISOString(), error: failure, loading: false });
      } catch (error) {
        if (cancelled) return;
        setState({
          runs: [],
          at: null,
          error: error instanceof Error ? error.message : String(error),
          loading: false,
        });
      } finally {
        if (!cancelled) timer = setTimeout(read, 5000);
      }
    };

    void read();
    return () => {
      cancelled = true;
      if (timer !== null) clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  return state;
}

function RunList({ projectId }: { projectId: string | null }): React.ReactElement {
  const projects = useApi<Src<Project[]>>("/api/projects", 30_000);
  const projectList = projects.data !== null && projects.data.available ? projects.data.data : [];
  const ids = projectId !== null ? [projectId] : projectList.map((project) => project.id);
  const all = useAllRuns(ids);
  const { state: stream } = useStreamContext();

  const live = stream.snapshot === null ? new Set<string>() : new Set(stream.snapshot.runningRuns.map((run) => run.id));
  const runs = all.runs.filter((run) => projectId === null || run.projectId === projectId);
  const composite: Src<NamedRun[]> | null =
    all.error !== null
      ? { available: false, reason: all.error }
      : all.at === null
        ? null
        : { available: true, at: all.at, stale: false, data: runs };

  if (projects.data !== null && !projects.data.available) {
    return <p className="text-xs text-bad">Unavailable: {projects.data.reason}</p>;
  }

  return (
    <Source<NamedRun[]>
      title="Orchestrator runs"
      description={projectId === null ? "all registered projects · /api/projects/:id" : `project ${projectId}`}
      source={composite}
      isEmpty={(rows) => rows.length === 0}
      empty={
        projectId === null
          ? "No orchestrator runs recorded for any registered project yet."
          : "No orchestrator runs recorded for this project yet."
      }
      bodyClassName="p-0"
    >
      {(rows) => (
        <TableWrap>
          <Table>
            <THead>
              <TR>
                <TH>Run</TH>
                <TH>Project</TH>
                <TH>Orchestrator</TH>
                <TH>Model / effort</TH>
                <TH>Started</TH>
                <TH className="text-right">Duration</TH>
                <TH>Exit</TH>
                <TH>End state</TH>
              </TR>
            </THead>
            <TBody>
              {rows.map((run) => (
                <TR key={run.id}>
                  <TD>
                    <Link href={`/orchestrators?run=${encodeURIComponent(run.id)}`} className="font-mono text-2xs">
                      {run.id}
                    </Link>
                    {live.has(run.id) ? (
                      <Badge tone="accent" className="ml-1">
                        live
                      </Badge>
                    ) : null}
                  </TD>
                  <TD className="max-w-40 truncate" title={run.projectName}>
                    {run.projectName}
                  </TD>
                  <TD>
                    <Badge tone="neutral">{run.orchestrator}</Badge>
                  </TD>
                  <TD className="max-w-40 truncate text-2xs text-muted" title={`${run.model ?? "—"} ${run.effort ?? ""}`}>
                    {run.model ?? "—"} {run.effort === null ? "" : `· ${run.effort}`}
                  </TD>
                  <TD>
                    <Time value={run.startedAt} />
                  </TD>
                  <TD className="dash-numeric text-right">{duration(run.startedAt, run.endedAt)}</TD>
                  <TD>
                    <ExitBadge code={run.exitCode} />
                  </TD>
                  <TD>
                    <StateBadge state={run.endState ?? (run.endedAt === null ? "running" : null)} />
                  </TD>
                </TR>
              ))}
            </TBody>
          </Table>
        </TableWrap>
      )}
    </Source>
  );
}

function RunView({ runId }: { runId: string }): React.ReactElement {
  const state = useApi<Src<RunDetail>>(`/api/runs/${encodeURIComponent(runId)}`, 5000);
  const src = orUnavailable(state);
  const { state: stream } = useStreamContext();
  const liveLines =
    stream.snapshot === null
      ? null
      : (stream.snapshot.latestEvents.find((entry) => entry.runId === runId)?.lines ?? null);

  const meta: { at: string | null; stale: boolean | undefined } =
    src !== null && src.available ? { at: src.at, stale: src.stale } : { at: null, stale: undefined };

  return (
    <>
      <PageHeader
        title={runId}
        subtitle="GET /api/runs/:id · events, stderr, gates, transitions"
        actions={
          <>
            <SourceMeta at={meta.at} stale={meta.stale} />
            <Button size="sm" variant="ghost" onClick={() => setQueryParam("run", null)}>
              back to runs
            </Button>
          </>
        }
      />
      <SrcGate source={src}>
        {(detail) => {
          const run = detail.run;
          return (
            <Stack>
              <Panel title="Run" description={`project ${run.projectId}`} {...meta}>
                <Kv
                  columns={4}
                  items={[
                    { label: "Orchestrator", value: <Badge tone="neutral">{run.orchestrator}</Badge> },
                    { label: "Model", value: run.model ?? "—" },
                    { label: "Effort", value: run.effort ?? "—" },
                    { label: "Pid", value: <Mono>{run.pid === null ? "—" : String(run.pid)}</Mono> },
                    { label: "Prompt", value: run.promptKind ?? "—" },
                    {
                      label: "Session",
                      value: <Mono className="text-muted">{run.sessionId ?? "—"}</Mono>,
                    },
                    { label: "Started", value: <Time value={run.startedAt} /> },
                    { label: "Ended", value: <Time value={run.endedAt} /> },
                    { label: "Duration", value: duration(run.startedAt, run.endedAt) },
                    { label: "Exit", value: <ExitBadge code={run.exitCode} /> },
                    { label: "End state", value: <StateBadge state={run.endState ?? (run.endedAt === null ? "running" : null)} /> },
                    { label: "Resumed", value: <Badge tone={run.resumedSession ? "warn" : "neutral"}>{run.resumedSession ? "yes" : "no"}</Badge> },
                    { label: "Prev run", value: <Mono className="text-muted">{run.prevRunId ?? "—"}</Mono> },
                    { label: "Recovery id", value: <Mono className="text-muted">{run.recoveryId === null ? "—" : String(run.recoveryId)}</Mono> },
                    {
                      label: "Events path",
                      value: <Mono className="text-muted" title={run.eventsPath ?? undefined}>{run.eventsPath ?? "—"}</Mono>,
                    },
                  ]}
                />
              </Panel>

              <Grid columns={2}>
                <Source
                  title="Run logs"
                  description="events.jsonl + stderr.log tails, redacted server-side"
                  source={detail.logs}
                  isEmpty={(logs) => logs.events === null && logs.stderr === null}
                  empty="No log files written for this run."
                >
                  {(logs) => (
                    <Tabs
                      label="Run log source"
                      tabs={[
                        {
                          id: "events",
                          label: "events.jsonl",
                          count: splitLines(logs.events).length,
                          content: (
                            <LogPane
                              lines={splitLines(logs.events)}
                              empty="events.jsonl is empty or missing."
                              maxHeight="20rem"
                            />
                          ),
                        },
                        {
                          id: "stderr",
                          label: "stderr.log",
                          count: splitLines(logs.stderr).length,
                          content: (
                            <LogPane
                              lines={splitLines(logs.stderr)}
                              empty="stderr.log is empty or missing."
                              maxHeight="20rem"
                            />
                          ),
                        },
                      ]}
                    />
                  )}
                </Source>

                <Panel
                  title="Event tail"
                  description="last 100 JSONL lines from the run's events file"
                  {...meta}
                  isEmpty={detail.events.length === 0}
                  empty="The run's events file has no lines yet."
                >
                  <LogPane lines={detail.events} maxHeight="20rem" />
                </Panel>
              </Grid>

              <Panel
                title="SSE live tail"
                description="event: tick · /api/stream (newest 20 lines for running runs)"
                at={stream.lastTickAt}
                isEmpty={liveLines === null || liveLines.length === 0}
                empty={
                  stream.snapshot === null
                    ? "No snapshot received from /api/stream yet."
                    : "This run is not in the live snapshot (it is not open, or it is outside the newest 10)."
                }
              >
                <LogPane lines={liveLines ?? []} maxHeight="14rem" />
              </Panel>

              <Grid columns={2}>
                <Panel
                  title="Gate results"
                  description="isolation gate checks for this run"
                  {...meta}
                  isEmpty={detail.gateResults.length === 0}
                  empty="No gate results recorded for this run."
                  bodyClassName="p-0"
                >
                  <TableWrap>
                    <Table>
                      <THead>
                        <TR>
                          <TH>Check</TH>
                          <TH>OK</TH>
                          <TH>Detail</TH>
                          <TH className="text-right">At</TH>
                        </TR>
                      </THead>
                      <TBody>
                        {detail.gateResults.map((gate) => (
                          <TR key={gate.id}>
                            <TD>
                              <Mono>{gate.checkName}</Mono>
                            </TD>
                            <TD>
                              <Badge tone={gate.ok === 1 || gate.ok === true ? "ok" : "bad"}>
                                {gate.ok === 1 || gate.ok === true ? "pass" : "fail"}
                              </Badge>
                            </TD>
                            <TD className="max-w-72 truncate text-2xs text-muted" title={gate.detail ?? undefined}>
                              {gate.detail ?? "—"}
                            </TD>
                            <TD className="text-right">
                              <Time value={gate.at} />
                            </TD>
                          </TR>
                        ))}
                      </TBody>
                    </Table>
                  </TableWrap>
                </Panel>

                <Panel
                  title="State transitions"
                  description="project state machine, newest first"
                  {...meta}
                  isEmpty={detail.transitions.length === 0}
                  empty="No state transitions recorded for this project."
                  bodyClassName="p-0"
                >
                  <TableWrap>
                    <Table>
                      <THead>
                        <TR>
                          <TH>From</TH>
                          <TH>To</TH>
                          <TH>Reason</TH>
                          <TH className="text-right">At</TH>
                        </TR>
                      </THead>
                      <TBody>
                        {detail.transitions.map((transition) => (
                          <TR key={transition.id}>
                            <TD>
                              <StateBadge state={transition.fromState} />
                            </TD>
                            <TD>
                              <StateBadge state={transition.toState} />
                            </TD>
                            <TD className="max-w-56 truncate text-2xs text-muted" title={transition.reason ?? undefined}>
                              {transition.reason ?? "—"}
                            </TD>
                            <TD className="whitespace-nowrap text-right text-2xs text-muted" title={transition.at}>
                              {ago(transition.at)}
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

export default function OrchestratorsPage(): React.ReactElement {
  const run = useQueryParam("run");
  const projectId = useQueryParam("project");

  if (run !== null) {
    return <RunView runId={run} />;
  }

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <ProjectPicker param="project" value={projectId} label="Project filter" placeholder="All projects" />
      </div>
      <RunList projectId={projectId} />
    </div>
  );
}
