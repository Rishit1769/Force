"use client";
import { ProjectLink } from "@/components/project-link";
import { ProjectsInsights } from "@/components/insights";
import { FolderGit2 as PageIcon } from "lucide-react";

import Link from "next/link";
import { useApi, orUnavailable, setQueryParam, useQueryParam } from "@/lib/api";
import { Grid, PageHeader, Stack } from "@/components/page";
import { Kv, Mono, Panel, Source, SourceMeta, SrcGate, Time } from "@/components/source";
import { ExitBadge, StateBadge } from "@/components/state";
import { ProjectPicker } from "@/components/project-picker";
import { Timeline, type TimelineRow } from "@/components/timeline";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { Table, TBody, TD, TH, THead, TR, TableWrap } from "@/components/ui/table";
import { ago, duration, num, shortId, tokensIn, workerTokens } from "@/lib/format";
import type { ImplementationPlanView, Project, ProjectDetail, Run, ScopedWorker, Src } from "@/lib/types";

function RunsTable({ runs }: { runs: Run[] }): React.ReactElement {
  return (
    <TableWrap>
      <Table>
        <THead>
          <TR>
            <TH>Run</TH>
            <TH>Orchestrator</TH>
            <TH>Model</TH>
            <TH>Started</TH>
            <TH className="text-right">Duration</TH>
            <TH>Exit</TH>
            <TH>State</TH>
          </TR>
        </THead>
        <TBody>
          {runs.map((run) => (
            <TR key={run.id}>
              <TD>
                <Link href={`/orchestrators?run=${encodeURIComponent(run.id)}`} className="font-mono text-2xs">
                  {run.id}
                </Link>
              </TD>
              <TD>
                <Badge tone="neutral">{run.orchestrator}</Badge>
                {run.resumedSession ? <Badge tone="warn" className="ml-1">resumed</Badge> : null}
              </TD>
              <TD className="max-w-32 truncate" title={run.model ?? undefined}>
                {run.model ?? "—"}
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
  );
}

function ProjectList({ filter }: { filter: React.ReactNode }): React.ReactElement {
  const state = useApi<Src<Project[]>>("/api/projects", 5000);
  const src = orUnavailable(state);

  return (
    <>
      <PageHeader
        icon={PageIcon}
        title="Projects"
        subtitle="Registered repositories, approvals, and implementation progress"
        actions={<>{filter}<SourceMeta at={src !== null && src.available ? src.at : null} stale={src !== null && src.available ? src.stale : undefined} /></>}
      />
      <Source<Project[]>
        title="Registry"
        description="every registered project"
        source={src}
        isEmpty={(projects) => projects.length === 0}
        empty="No projects registered. Run force init in a repository to create one."
        bodyClassName="p-0"
      >
        {(projects) => (
          <TableWrap>
            <Table>
              <THead>
                <TR>
                  <TH>Name</TH>
                  <TH>Id</TH>
                  <TH>State</TH>
                  <TH>Spec</TH>
                  <TH>Path</TH>
                  <TH className="text-right">Updated</TH>
                  <TH className="text-right">Open</TH>
                </TR>
              </THead>
              <TBody>
                {projects.map((project) => (
                  <TR key={project.id}>
                    <TD className="font-medium"><ProjectLink id={project.id}>{project.name}</ProjectLink></TD>
                    <TD>
                      <Mono className="text-muted">{project.id}</Mono>
                    </TD>
                    <TD>
                      <StateBadge state={project.state} />
                    </TD>
                    <TD>
                      <Mono className="text-muted" title={project.specHash ?? undefined}>
                        {project.specHash === null ? "—" : shortId(project.specHash, 12)}
                      </Mono>
                      {project.specStatus !== null ? (
                        <Badge tone="neutral" className="ml-1">
                          {project.specStatus}
                        </Badge>
                      ) : null}
                    </TD>
                    <TD className="max-w-72 truncate font-mono text-2xs text-muted" title={project.path}>
                      {project.path}
                    </TD>
                    <TD className="whitespace-nowrap text-right text-2xs text-muted" title={project.updatedAt}>
                      {ago(project.updatedAt)}
                    </TD>
                    <TD className="text-right">
                      <Link
                        href={`/projects?id=${encodeURIComponent(project.id)}`}
                        aria-label={`Open project ${project.name}`}
                        className={buttonVariants({ size: "sm", variant: "ghost" })}
                      >
                        overview
                      </Link>
                    </TD>
                  </TR>
                ))}
              </TBody>
            </Table>
          </TableWrap>
        )}
      </Source>
    </>
  );
}

function PlanPanel({ implementation, projectId }: { implementation: ImplementationPlanView; projectId: string }): React.ReactElement {
  const { plan, completion, status, reason } = implementation;
  const mapped = new Set(plan?.conditions.flatMap((condition) => condition.checkIds.length > 0
    ? condition.requirementIds.map((id) => id.toUpperCase()) : []));
  return (
    <Panel title="Implementation plan">
      <Stack>
        <Kv items={[
          { label: "Plan status", value: status.replaceAll("_", " ") },
          { label: "Requirements mapped to checks", value: plan === null ? "—" : `${mapped.size}/${plan.requirements.length}` },
          { label: "Verified revision", value: completion === null ? "—" : <Mono>{completion.head}</Mono> },
          { label: "Acceptance", value: <Link href={`/tests?id=${encodeURIComponent(projectId)}`}>View checks and evidence</Link> },
        ]} />
        {reason === null ? null : <p className="text-xs text-muted">{reason}</p>}
        {plan?.blockers.map((blocker) => <p key={blocker} className="text-xs">{blocker}</p>)}
        {plan?.ambiguities.map((item) => <p key={item} className="text-xs">{item}</p>)}
        {plan?.phases.map((phase) => (
          <details key={phase.id} className="text-xs">
            <summary className="cursor-pointer">
              <Mono>{phase.id}</Mono> {phase.description} · {phase.state}
            </summary>
            {phase.dependsOn.length === 0 ? null : <p className="text-muted">Requires {phase.dependsOn.join(", ")}</p>}
            <ul className="ml-4 mt-1 space-y-1">
              {phase.tasks.map((task) => (
                <li key={task.id}>
                  <Mono>{task.id}</Mono> {task.description} · {task.state}
                  {task.commits.length === 0 ? null : <span className="text-muted"> · {task.commits.map((sha) => shortId(sha, 8)).join(", ")}</span>}
                </li>
              ))}
            </ul>
          </details>
        ))}
      </Stack>
    </Panel>
  );
}

function ProjectView({ id, filter }: { id: string; filter: React.ReactNode }): React.ReactElement {
  const state = useApi<Src<ProjectDetail>>(`/api/projects/${encodeURIComponent(id)}`, 5000);
  const src = orUnavailable(state);
  const workers = useApi<Src<ScopedWorker[]>>(`/api/workers?project=${encodeURIComponent(id)}`, 10_000);
  const workerSrc = orUnavailable(workers);

  const meta: { at: string | null; stale: boolean | undefined } =
    src !== null && src.available ? { at: src.at, stale: src.stale } : { at: null, stale: undefined };

  return (
    <>
      <PageHeader
        icon={PageIcon}
        title={src?.available ? src.data.project.name : "Project records"}
        subtitle="Specification, run history, and project evidence"
        actions={
          <>
            {filter}
            <SourceMeta at={meta.at} stale={meta.stale} />
            <Button size="sm" variant="ghost" onClick={() => setQueryParam("id", null)}>
              back to list
            </Button>
          </>
        }
      />
      <SrcGate source={src}>
        {(detail) => {
          const rows: TimelineRow[] = (workerSrc !== null && workerSrc.available ? workerSrc.data : []).map(
            (worker) => ({
              id: worker.id,
              label: worker.title ?? worker.id,
              sublabel: `${worker.model ?? "model —"} · ${worker.provider ?? "provider —"}`,
              start: worker.startedAt,
              end: worker.endedAt,
              open: worker.endedAt === null,
              tone: worker.endedAt === null ? "accent" : "ok",
              title: `${worker.id} · tokens ${num(workerTokens(worker))} · tool calls ${num(worker.toolCallCount)} · ${tokensIn(worker)}`,
            }),
          );
          return (
            <Stack>
              <Grid columns={2}>
                <Panel title="Project" description={detail.project.path} {...meta}>
                  <Kv
                    items={[
                      { label: "Name", value: detail.project.name },
                      { label: "Id", value: <Mono>{detail.project.id}</Mono> },
                      { label: "State", value: <StateBadge state={detail.project.state === "completed" && detail.implementation.completion === null ? "verification required" : detail.project.state} /> },
                      { label: "Spec hash", value: <Mono>{detail.project.specHash ?? "—"}</Mono> },
                      { label: "Spec status", value: detail.project.specStatus ?? "—" },
                      { label: "Created", value: <Time value={detail.project.createdAt} /> },
                      { label: "Updated", value: <Time value={detail.project.updatedAt} /> },
                      {
                        label: "Lock",
                        value:
                          detail.lock === null ? (
                            <Badge tone="neutral">none</Badge>
                          ) : (
                            <span className="flex items-center gap-1">
                              <Badge tone={detail.lock.alive ? "ok" : "warn"}>
                                pid {detail.lock.pid} {detail.lock.alive ? "alive" : "stale"}
                              </Badge>
                              <Mono className="text-muted">{detail.lock.orchestrator}</Mono>
                            </span>
                          ),
                      },
                      {
                        label: "Block reason",
                        value: detail.project.blockReason ?? "—",
                      },
                    ]}
                  />
                </Panel>

                <Panel title="Spec" description="dream_build.md" {...meta}>
                  {detail.spec === null ? (
                    <p className="px-1 py-2 text-xs text-muted">No dream_build.md in this repository.</p>
                  ) : (
                    <div className="flex flex-col gap-2">
                      <Kv
                        items={[
                          { label: "Hash", value: <Mono>{detail.spec.hash}</Mono> },
                          { label: "Status", value: detail.spec.status ?? "—" },
                          {
                            label: "Approved",
                            value: (
                              <Badge tone={detail.spec.statusApproved ? "ok" : "warn"}>
                                {detail.spec.statusApproved ? "approved" : "not approved"}
                              </Badge>
                            ),
                          },
                          { label: "Test command", value: <Mono>{detail.spec.testCommand ?? "—"}</Mono> },
                        ]}
                      />
                      <div>
                        <div className="text-2xs uppercase tracking-wider text-muted">Phases</div>
                        {detail.spec.phases.length === 0 ? (
                          <p className="text-xs text-muted">No phases parsed from the spec.</p>
                        ) : (
                          <ul className="mt-0.5 flex flex-col gap-0.5">
                            {detail.spec.phases.map((phase) => (
                              <li key={phase.id} className="flex gap-2 text-xs">
                                <Mono className="w-14 shrink-0 text-accent">{phase.id}</Mono>
                                <span className="min-w-0 truncate" title={phase.goal}>
                                  {phase.goal}
                                </span>
                              </li>
                            ))}
                          </ul>
                        )}
                      </div>

                    </div>
                  )}
                </Panel>
              </Grid>

              <PlanPanel implementation={detail.implementation} projectId={id} />

              <Panel title="Worker timeline" description="GET /api/workers?project=…" {...meta}>
                <Timeline rows={rows} emptyLabel="No worker sessions recorded for this project yet." />
              </Panel>

              <Panel
                title="Runs"
                description={`${detail.runs.length} run(s), newest first`}
                {...meta}
                isEmpty={detail.runs.length === 0}
                empty="No orchestrator runs recorded for this project yet."
                bodyClassName="p-0"
              >
                <RunsTable runs={detail.runs} />
              </Panel>

              <Grid columns={2}>
                <Source
                  title="PROGRESS.md"
                  description="table rows, cells as written"
                  source={detail.progress}
                  isEmpty={(progress) => progress.length === 0}
                  empty="PROGRESS.md has no table rows."
                  bodyClassName="p-0"
                >
                  {(progress) => (
                    <TableWrap>
                      <Table>
                        <TBody>
                          {progress.map((row, index) => (
                            <TR key={index}>
                              {row.cells.map((cell, cellIndex) => (
                                <TD key={cellIndex} className="text-2xs">
                                  {cell}
                                </TD>
                              ))}
                            </TR>
                          ))}
                        </TBody>
                      </Table>
                    </TableWrap>
                  )}
                </Source>

                <Source
                  title="Tasks"
                  description="briefs ↔ out files"
                  source={detail.tasks}
                  isEmpty={(pairs) => pairs.length === 0}
                  empty="No brief/out pairs for this project yet."
                  bodyClassName="p-0"
                >
                  {(pairs) => (
                    <TableWrap>
                      <Table>
                        <THead>
                          <TR>
                            <TH>Brief</TH>
                            <TH>Out</TH>
                            <TH>Exit</TH>
                            <TH className="text-right">Duration</TH>
                          </TR>
                        </THead>
                        <TBody>
                          {pairs.map((pair) => (
                            <TR key={pair.brief.name}>
                              <TD className="max-w-56 truncate font-mono text-2xs" title={pair.brief.name}>
                                {pair.brief.name}
                              </TD>
                              <TD className="max-w-56 truncate font-mono text-2xs" title={pair.out?.name}>
                                {pair.out === null ? <span className="text-muted">no out file</span> : pair.out.name}
                              </TD>
                              <TD>
                                <ExitBadge code={pair.out?.exit ?? null} />
                              </TD>
                              <TD className="dash-numeric text-right text-2xs">
                                {pair.out === null ? "—" : duration(pair.brief.mtime, pair.out.mtime)}
                              </TD>
                            </TR>
                          ))}
                        </TBody>
                      </Table>
                    </TableWrap>
                  )}
                </Source>
              </Grid>
            </Stack>
          );
        }}
      </SrcGate>
    </>
  );
}

export default function ProjectsPage(): React.ReactElement {
  const id = useQueryParam("id");
  const filter = <ProjectPicker param="id" value={id} placeholder="All projects" label="Project" />;
  return (
    <div className="flex flex-col gap-4">
      {id === null ? <ProjectList filter={filter} /> : <ProjectView id={id} filter={filter} />}
      <ProjectsInsights project={id} />
    </div>
  );
}
