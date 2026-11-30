"use client";
import { GitInsights } from "@/components/insights";
import { GitBranch as PageIcon } from "lucide-react";

import { orUnavailable, useApi, useQueryParam } from "@/lib/api";
import { Grid, PageHeader, Stat, Stack } from "@/components/page";
import { Mono, Panel, Source, SourceMeta, Time } from "@/components/source";
import { ProjectPicker } from "@/components/project-picker";
import { Badge } from "@/components/ui/badge";
import { Table, TBody, TD, TH, THead, TR, TableWrap } from "@/components/ui/table";
import { num, shortId } from "@/lib/format";
import type { GitActivity, Src } from "@/lib/types";

export default function GitPage(): React.ReactElement {
  const projectId = useQueryParam("id");
  const state = useApi<Src<GitActivity>>(
    projectId === null ? null : `/api/git/${encodeURIComponent(projectId)}`,
    10_000,
  );
  const src = orUnavailable(state);

  return (
    <>
      <PageHeader
        icon={PageIcon}
        title="Git"
        subtitle="GET /api/git/:projectId · git log -50, branch, dirty files"
        actions={
          <>
            <ProjectPicker param="id" value={projectId} placeholder="Select a project…" />
            <SourceMeta
              at={src !== null && src.available ? src.at : null}
              stale={src !== null && src.available ? src.stale : undefined}
            />
          </>
        }
      />
      <div className="mb-6"><GitInsights project={projectId} /></div>
      <Stack>
        {projectId === null ? (
          <Panel title="Git activity" description="select a project">
            <p className="text-xs text-muted">Pick a project to read its git state. Nothing is fetched until then.</p>
          </Panel>
        ) : (
          <Source<GitActivity> title="Repository state" description={projectId} source={src}>
            {(activity) => (
              <div className="flex flex-col gap-3">
                <Grid columns={4}>
                  <Stat
                    label="Branch"
                    value={<Mono className="text-sm">{activity.branch ?? "—"}</Mono>}
                    tone={activity.branch === null ? "warn" : "accent"}
                  />
                  <Stat
                    label="Dirty files"
                    value={num(activity.dirtyCount)}
                    tone={activity.dirtyCount > 0 ? "warn" : "ok"}
                  />
                  <Stat label="Commits shown" value={num(activity.log.length)} hint="limit 50" />
                  <Stat label="Phases with commits" value={num(activity.phases.length)} />
                </Grid>
              </div>
            )}
          </Source>
        )}

        {projectId !== null ? (
          <Source<GitActivity>
            title="Dirty files"
            description="git status --porcelain"
            source={src}
            isEmpty={(activity) => activity.dirty.length === 0}
            empty="Working tree is clean."
          >
            {(activity) => (
              <ul className="flex flex-col gap-0.5">
                {activity.dirty.map((file) => (
                  <li key={file} className="truncate font-mono text-2xs text-fg/90" title={file}>
                    {file}
                  </li>
                ))}
              </ul>
            )}
          </Source>
        ) : null}

        {projectId !== null ? (
          <Grid columns={2}>
            <Source<GitActivity>
              title="Commits"
              description="git log, newest first"
              source={src}
              isEmpty={(activity) => activity.log.length === 0}
              empty="No commits recorded in this repository."
              bodyClassName="p-0"
            >
              {(activity) => (
                <TableWrap>
                  <Table>
                    <THead>
                      <TR>
                        <TH>Hash</TH>
                        <TH>Subject</TH>
                        <TH>Author</TH>
                        <TH className="text-right">Date</TH>
                      </TR>
                    </THead>
                    <TBody>
                      {activity.log.map((commit) => (
                        <TR key={commit.hash}>
                          <TD>
                            <Mono className="text-accent" title={commit.hash}>
                              {shortId(commit.hash, 8)}
                            </Mono>
                          </TD>
                          <TD className="max-w-96 truncate" title={commit.subject}>
                            {commit.subject}
                          </TD>
                          <TD className="max-w-32 truncate text-2xs text-muted">{commit.author}</TD>
                          <TD className="whitespace-nowrap text-right">
                            <Time value={commit.date} />
                          </TD>
                        </TR>
                      ))}
                    </TBody>
                  </Table>
                </TableWrap>
              )}
            </Source>

            <Source<GitActivity>
              title="Per-phase commits"
              description="commits whose subject names a phase"
              source={src}
              isEmpty={(activity) => activity.phases.length === 0}
              empty="No commit subject mentions a phase id."
              bodyClassName="p-0"
            >
              {(activity) => (
                <TableWrap>
                  <Table>
                    <THead>
                      <TR>
                        <TH>Phase</TH>
                        <TH className="text-right">Commits</TH>
                        <TH className="text-right">Share</TH>
                      </TR>
                    </THead>
                    <TBody>
                      {activity.phases.map((phase) => {
                        const total = activity.phases.reduce((acc, item) => acc + item.commits, 0);
                        return (
                          <TR key={phase.phase}>
                            <TD>
                              <Badge tone="neutral">{phase.phase}</Badge>
                            </TD>
                            <TD className="dash-numeric text-right">{num(phase.commits)}</TD>
                            <TD className="dash-numeric text-right text-2xs text-muted">
                              {total === 0 ? "—" : `${Math.round((phase.commits / total) * 100)}%`}
                            </TD>
                          </TR>
                        );
                      })}
                    </TBody>
                  </Table>
                </TableWrap>
              )}
            </Source>
          </Grid>
        ) : null}
      </Stack>
    </>
  );
}
