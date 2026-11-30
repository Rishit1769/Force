"use client";
import { ProjectLink } from "@/components/project-link";
import { TaskBoard } from "@/components/insights";
import { ListChecks as PageIcon } from "lucide-react";

import { orUnavailable, useApi, useQueryParam } from "@/lib/api";
import { Grid, PageHeader, Stat, Stack } from "@/components/page";
import { Empty, Mono, Panel, SourceMeta, SrcGate, Time, Unavailable } from "@/components/source";
import { ExitBadge } from "@/components/state";
import { ProjectPicker } from "@/components/project-picker";
import { Badge } from "@/components/ui/badge";
import { Table, TBody, TD, TH, THead, TR, TableWrap } from "@/components/ui/table";
import { bytes, duration } from "@/lib/format";
import type { Src, TaskRow } from "@/lib/types";

export default function TasksPage(): React.ReactElement {
  const projectId = useQueryParam("project");
  const path = projectId === null ? "/api/tasks" : `/api/tasks?project=${encodeURIComponent(projectId)}`;
  const state = useApi<Src<TaskRow[]>>(path, 10_000);
  const src = orUnavailable(state);

  const rows = src !== null && src.available ? src.data : [];
  const briefCount = rows.reduce((acc, row) => acc + (row.briefs.available ? row.briefs.data.length : 0), 0);
  const pairCount = rows.reduce((acc, row) => acc + (row.pairs === null ? 0 : row.pairs.length), 0);
  const failures = rows.reduce(
    (acc, row) =>
      acc + (row.pairs === null ? 0 : row.pairs.filter((pair) => pair.out !== null && pair.out.exit !== null && pair.out.exit !== 0).length),
    0,
  );

  return (
    <>
      <PageHeader
        icon={PageIcon}
        title="Tasks"
        subtitle="Implementation progress, phase dependencies, and worker handoffs"
        actions={
          <SourceMeta
            at={src !== null && src.available ? src.at : null}
            stale={src !== null && src.available ? src.stale : undefined}
          />
        }
      />
      <div className="mb-6"><TaskBoard project={projectId} /></div>
      <Stack>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <ProjectPicker param="project" value={projectId} placeholder="All projects" label="Project filter" />
          <div className="flex flex-wrap gap-2">
            <Stat label="Briefs" value={String(briefCount)} />
            <Stat label="Paired" value={String(pairCount)} />
            <Stat label="Non-zero exits" value={String(failures)} tone={failures > 0 ? "bad" : "ok"} />
          </div>
        </div>

        <SrcGate
          source={src}
          isEmpty={(list) => list.length === 0}
          empty={
            projectId === null
              ? "No registered projects, so no briefs or outs to pair."
              : "This project has no brief/out files yet."
          }
        >
          {(list) => (
            <div className="flex flex-col gap-3">
              {list.map((row) => {
                const pairs = row.pairs === null ? null : [...row.pairs].sort((a, b) => Date.parse(b.brief.mtime) - Date.parse(a.brief.mtime));
                const reason =
                  row.pairs === null
                    ? !row.briefs.available
                      ? row.briefs.reason
                      : !row.outs.available
                        ? row.outs.reason
                        : "briefs and outs could not be paired"
                    : null;
                return (
                  <Panel
                    key={row.projectId}
                    title={<ProjectLink id={row.projectId}>{row.projectName}</ProjectLink>}
                    description={`${row.projectId} · briefs ${row.briefs.available ? row.briefs.data.length : "—"} · outs ${row.outs.available ? row.outs.data.length : "—"}`}
                    at={src !== null && src.available ? src.at : null}
                    stale={src !== null && src.available ? src.stale : undefined}
                    bodyClassName="p-0"
                  >
                    {reason !== null ? (
                      <div className="p-2">
                        <Unavailable reason={reason} />
                      </div>
                    ) : pairs === null || pairs.length === 0 ? (
                      <Empty>No brief/out pairs for this project yet.</Empty>
                    ) : (
                      <TableWrap>
                        <Table>
                          <THead>
                            <TR>
                              <TH>Brief</TH>
                              <TH className="text-right">Brief size</TH>
                              <TH>Brief written</TH>
                              <TH>Out file</TH>
                              <TH>EXIT</TH>
                              <TH className="text-right">Duration</TH>
                              <TH>Worker session</TH>
                            </TR>
                          </THead>
                          <TBody>
                            {pairs.map((pair) => (
                              <TR key={pair.brief.name}>
                                <TD className="max-w-72 truncate font-mono text-2xs" title={pair.brief.name}>
                                  {pair.brief.name}
                                </TD>
                                <TD className="dash-numeric whitespace-nowrap text-right text-2xs">
                                  {bytes(pair.brief.size)}
                                </TD>
                                <TD>
                                  <Time value={pair.brief.mtime} />
                                </TD>
                                <TD className="max-w-72 truncate font-mono text-2xs" title={pair.out?.name ?? undefined}>
                                  {pair.out === null ? (
                                    <Badge tone="warn">no out file</Badge>
                                  ) : (
                                    pair.out.name
                                  )}
                                </TD>
                                <TD>
                                  <ExitBadge code={pair.out?.exit ?? null} />
                                </TD>
                                <TD className="dash-numeric whitespace-nowrap text-right">
                                  {pair.out === null ? "—" : duration(pair.brief.mtime, pair.out.mtime)}
                                </TD>
                                <TD className="max-w-48 truncate">
                                  {pair.out === null || pair.out.sessionId === null ? (
                                    <span className="text-2xs text-muted">—</span>
                                  ) : (
                                    <Mono className="text-muted">{pair.out.sessionId}</Mono>
                                  )}
                                </TD>
                              </TR>
                            ))}
                          </TBody>
                        </Table>
                      </TableWrap>
                    )}
                  </Panel>
                );
              })}
            </div>
          )}
        </SrcGate>
      </Stack>
    </>
  );
}
