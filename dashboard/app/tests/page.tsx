"use client";
import { TestsInsights } from "@/components/insights";
import { FlaskConical as PageIcon } from "lucide-react";

import { orUnavailable, useApi, useQueryParam } from "@/lib/api";
import { Grid, PageHeader, Stat, Stack } from "@/components/page";
import { Mono, Panel, Source, SourceMeta, SrcGate, Time } from "@/components/source";
import { ExitBadge } from "@/components/state";
import { ProjectPicker } from "@/components/project-picker";
import { Badge } from "@/components/ui/badge";
import { Table, TBody, TD, TH, THead, TR, TableWrap } from "@/components/ui/table";
import { num } from "@/lib/format";
import type { Src, TestsPayload } from "@/lib/types";

export default function TestsPage(): React.ReactElement {
  const projectId = useQueryParam("id");
  const state = useApi<Src<TestsPayload>>(
    projectId === null ? null : `/api/tests/${encodeURIComponent(projectId)}`,
    10_000,
  );
  const src = orUnavailable(state);

  return (
    <>
      <PageHeader
        icon={PageIcon}
        title="Tests"
        subtitle="GET /api/tests/:projectId · verifications, AC matrix, PROGRESS.md evidence"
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
      <div className="mb-6"><TestsInsights project={projectId} /></div>
      <Stack>
        {projectId === null ? (
          <Panel title="Verification" description="select a project">
            <p className="text-xs text-muted">
              Pick a project to read its last FORCE verifications and its acceptance-criteria matrix.
            </p>
          </Panel>
        ) : (
          <SrcGate source={src}>
            {(data) => {
              const last = data.verifications[0];
              const verifiedAcs = data.acs.filter((ac) => ac.evidence.length > 0).length;
              return (
                <Stack>
                  <Grid columns={4}>
                    <Stat
                      label="Last verification"
                      value={last === undefined ? "—" : last.passed ? "passed" : "failed"}
                      hint={last === undefined ? "no verification recorded" : last.command}
                      tone={last === undefined ? undefined : last.passed ? "ok" : "bad"}
                    />
                    <Stat label="Verifications" value={num(data.verifications.length)} hint="newest 50" />
                    <Stat
                      label="AC with evidence"
                      value={`${verifiedAcs}/${data.acs.length}`}
                      hint="Independently verified"
                      tone={data.acs.length > 0 && verifiedAcs === data.acs.length ? "ok" : undefined}
                    />
                    <Stat
                      label="Test command"
                      value={<Mono className="text-xs">{data.testCommand ?? "—"}</Mono>}
                      hint="from dream_build.md"
                    />
                  </Grid>

                  <Source<TestsPayload>
                    title="Verifications"
                    description="verifications table, newest first"
                    source={src}
                    isEmpty={(value) => value.verifications.length === 0}
                    empty="No verifications recorded for this project yet."
                    bodyClassName="p-0"
                  >
                    {() => (
                      <TableWrap>
                        <Table>
                          <THead>
                            <TR>
                              <TH>#</TH>
                              <TH>Command</TH>
                              <TH>Result</TH>
                              <TH>EXIT</TH>
                              <TH>Summary</TH>
                              <TH>Run</TH>
                              <TH className="text-right">At</TH>
                            </TR>
                          </THead>
                          <TBody>
                            {data.verifications.map((verification) => (
                              <TR key={verification.id}>
                                <TD className="dash-numeric text-muted">{verification.id}</TD>
                                <TD className="max-w-72 truncate font-mono text-2xs" title={verification.command}>
                                  {verification.command}
                                </TD>
                                <TD>
                                  <Badge tone={verification.passed ? "ok" : "bad"}>
                                    {verification.passed ? "pass" : "fail"}
                                  </Badge>
                                </TD>
                                <TD>
                                  <ExitBadge code={verification.exitCode} />
                                </TD>
                                <TD className="max-w-64 truncate text-2xs text-muted" title={verification.summary ?? undefined}>
                                  {verification.summary ?? "—"}
                                </TD>
                                <TD className="max-w-40 truncate">
                                  <Mono className="text-muted">{verification.runId ?? "—"}</Mono>
                                </TD>
                                <TD className="text-right">
                                  <Time value={verification.at} />
                                </TD>
                              </TR>
                            ))}
                          </TBody>
                        </Table>
                      </TableWrap>
                    )}
                  </Source>

                  <Source<TestsPayload>
                    title="Acceptance criteria"
                    description="Conditions linked to the approved specification and FORCE check results"
                    source={src}
                    isEmpty={(value) => value.acs.length === 0}
                    empty="No acceptance conditions recorded yet."
                    bodyClassName="p-0"
                  >
                    {() => (
                      <TableWrap>
                        <Table>
                          <THead>
                            <TR>
                              <TH>AC</TH>
                              <TH>Requirement</TH>
                              <TH>Verified by</TH>
                            </TR>
                          </THead>
                          <TBody>
                            {data.acs.map((ac) => (
                              <TR key={ac.id}>
                                <TD>
                                  <Mono className="text-accent">{ac.id}</Mono>
                                </TD>
                                <TD className="max-w-96">{ac.requirement} <span className="text-muted">(line {ac.line})</span></TD>
                                <TD>
                                  {ac.evidence.length === 0 ? (
                                    <Badge tone="warn">awaiting verification{ac.checkIds.length === 0 ? "" : ` · ${ac.checkIds.join(", ")}`}</Badge>
                                  ) : (
                                    <ul className="flex flex-col gap-0.5">
                                      {ac.evidence.map((line, index) => (
                                        <li
                                          key={index}
                                          className="max-w-96 truncate font-mono text-2xs text-muted"
                                          title={line}
                                        >
                                          {line}
                                        </li>
                                      ))}
                                    </ul>
                                  )}
                                </TD>
                              </TR>
                            ))}
                          </TBody>
                        </Table>
                      </TableWrap>
                    )}
                  </Source>

                  <Source
                    title="PROGRESS.md"
                    description="table rows, cells as written"
                    source={data.progress}
                    isEmpty={(rows) => rows.length === 0}
                    empty="PROGRESS.md has no table rows."
                    bodyClassName="p-0"
                  >
                    {(rows) => (
                      <TableWrap>
                        <Table>
                          <TBody>
                            {rows.map((row, index) => (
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
                </Stack>
              );
            }}
          </SrcGate>
        )}
      </Stack>
    </>
  );
}
