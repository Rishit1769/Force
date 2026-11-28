"use client";

import { orUnavailable, useApi } from "@/lib/api";
import { Grid, PageHeader, Stat, Stack } from "@/components/page";
import { Kv, Mono, Panel, Source, SourceMeta, SrcGate, Time } from "@/components/source";
import { Badge } from "@/components/ui/badge";
import { Table, TBody, TD, TH, THead, TR, TableWrap } from "@/components/ui/table";
import { bytes, num } from "@/lib/format";
import type { HealthData, Src } from "@/lib/types";

export default function SystemPage(): React.ReactElement {
  const state = useApi<Src<HealthData>>("/api/system", 15_000);
  const src = orUnavailable(state);

  return (
    <>
      <PageHeader
        title="System"
        subtitle="GET /api/system · binaries, docker, .env presence, registry, locks"
        actions={
          <SourceMeta
            at={src !== null && src.available ? src.at : null}
            stale={src !== null && src.available ? src.stale : undefined}
          />
        }
      />
      <SrcGate source={src}>
        {(health) => {
          const missing = health.versions.filter((item) => item.version === null);
          return (
            <Stack>
              <Grid columns={4}>
                <Stat
                  label="Binaries found"
                  value={`${health.versions.length - missing.length}/${health.versions.length}`}
                  hint={missing.map((item) => item.name).join(", ") || "all present"}
                  tone={missing.length === 0 ? "ok" : "warn"}
                />
                <Stat
                  label="Docker daemon"
                  value={health.docker.daemon ? "up" : "down"}
                  hint={health.docker.workerImage ? "force-worker:1 present" : "force-worker:1 missing"}
                  tone={health.docker.daemon && health.docker.workerImage ? "ok" : "bad"}
                />
                <Stat
                  label="~/.hermes/.env"
                  value={health.mainEnvPresent ? "present" : "missing"}
                  hint="presence only, contents never read"
                  tone={health.mainEnvPresent ? "ok" : "warn"}
                />
                <Stat
                  label="FORCE db"
                  value={bytes(health.forceDbSize)}
                  hint="force.db size"
                  tone={health.forceDbSize === null ? "warn" : undefined}
                />
              </Grid>

              <Source<HealthData>
                title="Binaries"
                description="--version, first line (5 s timeout)"
                source={src}
                isEmpty={(data) => data.versions.length === 0}
                empty="No binary versions probed."
                bodyClassName="p-0"
              >
                {() => (
                  <TableWrap>
                    <Table>
                      <THead>
                        <TR>
                          <TH>Binary</TH>
                          <TH>Version</TH>
                        </TR>
                      </THead>
                      <TBody>
                        {health.versions.map((item) => (
                          <TR key={item.name}>
                            <TD>
                              <Mono>{item.name}</Mono>
                            </TD>
                            <TD>
                              {item.version === null ? (
                                <Badge tone="bad">not found</Badge>
                              ) : (
                                <span className="truncate font-mono text-2xs text-muted" title={item.version}>
                                  {item.version}
                                </span>
                              )}
                            </TD>
                          </TR>
                        ))}
                      </TBody>
                    </Table>
                  </TableWrap>
                )}
              </Source>

              <Grid columns={2}>
                <Panel
                  title="Stale locks"
                  description="lock rows whose pid is gone"
                  at={src !== null && src.available ? src.at : null}
                  stale={src !== null && src.available ? src.stale : undefined}
                  isEmpty={health.staleLocks.length === 0}
                  empty="No stale locks."
                  bodyClassName="p-0"
                >
                  <TableWrap>
                    <Table>
                      <THead>
                        <TR>
                          <TH>Project</TH>
                          <TH className="text-right">Pid</TH>
                          <TH className="text-right">Acquired</TH>
                        </TR>
                      </THead>
                      <TBody>
                        {health.staleLocks.map((lock) => (
                          <TR key={`${lock.projectId}-${lock.pid}`}>
                            <TD>
                              <Mono>{lock.projectId}</Mono>
                            </TD>
                            <TD className="dash-numeric text-right">{lock.pid}</TD>
                            <TD className="text-right">
                              <Time value={lock.acquiredAt} />
                            </TD>
                          </TR>
                        ))}
                      </TBody>
                    </Table>
                  </TableWrap>
                </Panel>

                <Panel
                  title="Collector errors"
                  description="collector_errors, newest first"
                  at={src !== null && src.available ? src.at : null}
                  stale={src !== null && src.available ? src.stale : undefined}
                  isEmpty={health.collectorErrors.length === 0}
                  empty="No collector errors."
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
                        {health.collectorErrors.map((error, index) => (
                          <TR key={`${error.source}-${error.at}-${index}`}>
                            <TD>
                              <Mono>{error.source}</Mono>
                            </TD>
                            <TD className="max-w-72 truncate" title={error.message}>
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

              <Source<HealthData>
                title="Project isolation"
                description="per-project docker network, proxy and ds gateway"
                source={src}
                isEmpty={(data) => data.projects.length === 0}
                empty="No isolated project runtimes exist yet."
                bodyClassName="p-0"
              >
                {() => (
                  <TableWrap>
                    <Table>
                      <THead>
                        <TR>
                          <TH>Project</TH>
                          <TH>Network</TH>
                          <TH>Proxy</TH>
                          <TH>Gateway</TH>
                          <TH className="text-right">Stale locks</TH>
                        </TR>
                      </THead>
                      <TBody>
                        {health.projects.map((project) => (
                          <TR key={project.id}>
                            <TD className="max-w-48 truncate">{project.name}</TD>
                            <TD>
                              {project.network === null ? (
                                <Badge tone="neutral">—</Badge>
                              ) : (
                                <Badge tone={project.network.exists ? (project.network.internal ? "ok" : "bad") : "bad"}>
                                  {project.network.exists
                                    ? project.network.internal
                                      ? "internal"
                                      : "not internal"
                                    : "missing"}
                                </Badge>
                              )}
                            </TD>
                            <TD>
                              {project.proxy === null ? (
                                <Badge tone="neutral">—</Badge>
                              ) : (
                                <span className="flex flex-wrap items-center gap-1">
                                  <Badge tone={project.proxy.running ? "ok" : "bad"}>
                                    {project.proxy.running ? "running" : "down"}
                                  </Badge>
                                  <Badge tone={project.proxy.readOnly ? "ok" : "warn"}>
                                    {project.proxy.readOnly ? "read-only" : "writable"}
                                  </Badge>
                                  <Badge tone={project.proxy.capDropAll ? "ok" : "bad"}>
                                    {project.proxy.capDropAll ? "cap-drop:all" : "caps kept"}
                                  </Badge>
                                  <span className="text-2xs text-muted">
                                    allow: {project.proxy.allowConnect.length === 0 ? "none" : project.proxy.allowConnect.join(", ")}
                                  </span>
                                </span>
                              )}
                            </TD>
                            <TD>
                              {project.gateway.present ? (
                                <Badge tone="accent">{project.gateway.state ?? "present"}</Badge>
                              ) : (
                                <Badge tone="neutral">absent</Badge>
                              )}
                            </TD>
                            <TD className="dash-numeric text-right">{num(project.staleLocks.length)}</TD>
                          </TR>
                        ))}
                      </TBody>
                    </Table>
                  </TableWrap>
                )}
              </Source>

              <Panel title="Notes" description="what this page does not do">
                <Kv
                  items={[
                    { label: "Writes", value: "none — every route is GET" },
                    { label: "Secrets", value: "only .env presence is probed" },
                    { label: "Redaction", value: "log and event text is redacted server-side" },
                  ]}
                />
                <p className="mt-2 text-2xs text-muted">
                  Hermes <Mono>state.db</Mono> readability and skill/plugin state are not exposed by
                  /api/system; only the fields above are read.
                </p>
              </Panel>
            </Stack>
          );
        }}
      </SrcGate>
    </>
  );
}
