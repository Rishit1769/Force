"use client";
import { LogsInsights } from "@/components/insights";
import { SquareTerminal as PageIcon } from "lucide-react";

import Link from "next/link";
import { orUnavailable, setQueryParam, useApi, useQueryParam } from "@/lib/api";
import { useStreamContext, useStreamFilter } from "@/components/stream-provider";
import { PageHeader, Stack } from "@/components/page";
import { Mono, Panel, Source, SourceMeta, SrcGate, Time } from "@/components/source";
import { StateBadge, ExitBadge } from "@/components/state";
import { ProjectPicker, Select } from "@/components/project-picker";
import { LogPane } from "@/components/log-pane";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { Table, TBody, TD, TH, THead, TR, TableWrap } from "@/components/ui/table";
import { duration, splitLines } from "@/lib/format";
import type { ProjectDetail, RunDetail, Src } from "@/lib/types";

const SOURCES = [
  { value: "events", label: "events.jsonl" },
  { value: "stderr", label: "stderr.log" },
  { value: "live", label: "live (SSE tick)" },
];

function RunPicker({ projectId, runId }: { projectId: string; runId: string | null }): React.ReactElement {
  const detail = useApi<Src<ProjectDetail>>(`/api/projects/${encodeURIComponent(projectId)}`, 10_000);
  const runs = detail.data !== null && detail.data.available ? detail.data.data.runs : [];

  return (
    <Source
      title="Run"
      description={`project ${projectId} · pick a run to tail`}
      source={orUnavailable(detail)}
      isEmpty={(data) => data.runs.length === 0}
      empty="No orchestrator runs recorded for this project yet, so there is no log to tail."
      bodyClassName="p-0"
    >
      {(data) => (
        <TableWrap>
          <Table>
            <THead>
              <TR>
                <TH>Run</TH>
                <TH>Orchestrator</TH>
                <TH>Started</TH>
                <TH className="text-right">Duration</TH>
                <TH>Exit</TH>
                <TH>State</TH>
                <TH className="text-right">Tail</TH>
              </TR>
            </THead>
            <TBody>
              {data.runs.map((run) => (
                <TR key={run.id} className={run.id === runId ? "bg-accent/10" : undefined}>
                  <TD>
                    <Mono>{run.id}</Mono>
                  </TD>
                  <TD>
                    <Badge tone="neutral">{run.orchestrator}</Badge>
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
                  <TD className="text-right">
                    <Link
                      href={`/logs?project=${encodeURIComponent(projectId)}&run=${encodeURIComponent(run.id)}&source=events`}
                      aria-label={`Tail logs for run ${run.id}`}
                      className={buttonVariants({ size: "sm", variant: "ghost" })}
                    >
                      open
                    </Link>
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

function LogView({ runId, source }: { runId: string; source: string }): React.ReactElement {
  const state = useApi<Src<RunDetail>>(`/api/runs/${encodeURIComponent(runId)}`, 2000);
  const src = orUnavailable(state);
  const events = useApi<Src<{ runId: string; after: number; lines: string[]; total: number; next: number }>>(
    `/api/runs/${encodeURIComponent(runId)}/events`,
    5000,
  );
  const { state: stream } = useStreamContext();
  const liveLines =
    stream.snapshot === null ? null : (stream.snapshot.latestEvents.find((entry) => entry.runId === runId)?.lines ?? null);

  return (
    <Stack>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <SourceMeta at={src !== null && src.available ? src.at : null} stale={src !== null && src.available ? src.stale : undefined} />
          <Select
            label="Source"
            value={source}
            options={SOURCES}
            onChange={(value) => setQueryParam("source", value)}
          />
          {events.data !== null && events.data.available ? (
            <Badge tone="neutral">{events.data.data.total} event lines</Badge>
          ) : null}
        </div>
        <Button size="sm" variant="outline" onClick={state.refresh} aria-label="Refresh logs now">
          refresh
        </Button>
      </div>

      <SrcGate source={src}>
        {(detail) => {
          if (source === "live") {
            return (
              <Panel
                title="Live tail"
                description="event: tick from /api/stream · newest 20 lines, redacted server-side"
                at={stream.lastTickAt}
                isEmpty={liveLines === null || liveLines.length === 0}
                empty={
                  stream.snapshot === null
                    ? "No snapshot received from /api/stream yet."
                    : "This run is not in the live snapshot (not open, or outside the newest 10 open runs)."
                }
              >
                <LogPane lines={liveLines ?? []} maxHeight="32rem" />
              </Panel>
            );
          }
          const blob = source === "stderr" ? detail.logs.available ? detail.logs.data.stderr : null : detail.logs.available ? detail.logs.data.events : null;
          const lines = splitLines(blob);
          return (
            <Panel
              title={source === "stderr" ? "stderr.log" : "events.jsonl"}
              description={`run ${detail.run.id} · ${detail.run.projectId} · polled every 2 s`}
              at={src !== null && src.available ? src.at : null}
              stale={src !== null && src.available ? src.stale : undefined}
              isEmpty={lines.length === 0}
              empty={
                detail.logs.available
                  ? `${source === "stderr" ? "stderr.log" : "events.jsonl"} is empty or missing for this run.`
                  : "No log files written for this run."
              }
            >
              <LogPane lines={lines} maxHeight="32rem" />
            </Panel>
          );
        }}
      </SrcGate>

      <Panel
        title="Event tail via API"
        description="GET /api/runs/:id/events · 500 lines per page from the server's tail"
        at={events.data !== null && events.data.available ? events.data.at : null}
        stale={events.data !== null && events.data.available ? events.data.stale : undefined}
        isEmpty={events.data === null || !events.data.available || events.data.data.lines.length === 0}
        empty={
          events.data === null
            ? "Reading…"
            : !events.data.available
              ? `Unavailable: ${events.data.reason}`
              : "The run's events file has no lines."
        }
      >
        <LogPane lines={events.data !== null && events.data.available ? events.data.data.lines : []} maxHeight="24rem" />
      </Panel>
    </Stack>
  );
}

export default function LogsPage(): React.ReactElement {
  const projectId = useQueryParam("project");
  const runId = useQueryParam("run");
  const sourceParam = useQueryParam("source");
  const source = sourceParam !== null && SOURCES.some((item) => item.value === sourceParam) ? sourceParam : "events";
  useStreamFilter(projectId);

  return (
    <>
      <PageHeader
        icon={PageIcon}
        title="Logs"
        subtitle="run event + stderr tails and the SSE tick stream · already redacted by the server"
        actions={
          runId === null ? null : (
            <Button size="sm" variant="ghost" onClick={() => setQueryParam("run", null)}>
              back to runs
            </Button>
          )
        }
      />
      <div className="mb-6"><LogsInsights /></div>
      <Stack>
        <ProjectPicker param="project" value={projectId} placeholder="Select a project…" label="Project" onChange={(id) => {
          setQueryParam("project", id);
          setQueryParam("run", null);
        }} />

        {projectId === null ? (
          <Panel title="Live logs" description="select a project to list its runs">
            <p className="text-xs text-muted">
              Pick a project above. Logs are read from the run&apos;s <Mono>events.jsonl</Mono> and{" "}
              <Mono>stderr.log</Mono>, plus the <Mono>event: tick</Mono> stream for open runs.
            </p>
          </Panel>
        ) : runId === null ? (
          <RunPicker projectId={projectId} runId={null} />
        ) : (
          <LogView runId={runId} source={source} />
        )}
      </Stack>
    </>
  );
}
