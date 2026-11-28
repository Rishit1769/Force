"use client";

import { orUnavailable, useApi, useQueryParam } from "@/lib/api";
import { Grid, PageHeader, Stat, Stack } from "@/components/page";
import { Mono, Panel, Source, SourceMeta, SrcGate, Time } from "@/components/source";
import { ProjectPicker } from "@/components/project-picker";
import { Badge } from "@/components/ui/badge";
import { Table, TBody, TD, TH, THead, TR, TableWrap } from "@/components/ui/table";
import { num } from "@/lib/format";
import type { GateResult, SecurityEvent, SecurityPayload, Src } from "@/lib/types";

function severityTone(severity: string): "ok" | "warn" | "bad" | "neutral" {
  const value = severity.toLowerCase();
  if (value === "critical" || value === "high" || value === "error") return "bad";
  if (value === "medium" || value === "warn" || value === "warning") return "warn";
  if (value === "low" || value === "info") return "neutral";
  return "neutral";
}

function EventTable({ events, empty }: { events: SecurityEvent[]; empty: string }): React.ReactElement {
  if (events.length === 0) return <p className="px-1 py-3 text-xs text-muted">{empty}</p>;
  return (
    <TableWrap>
      <Table>
        <THead>
          <TR>
            <TH className="text-right">#</TH>
            <TH>Severity</TH>
            <TH>Kind</TH>
            <TH>Detail</TH>
            <TH>Project</TH>
            <TH>Run</TH>
            <TH>Session</TH>
            <TH className="text-right">At</TH>
          </TR>
        </THead>
        <TBody>
          {events.map((event) => (
            <TR key={event.id}>
              <TD className="dash-numeric text-right text-muted">{event.id}</TD>
              <TD>
                <Badge tone={severityTone(event.severity)}>{event.severity}</Badge>
              </TD>
              <TD>
                <Mono>{event.kind}</Mono>
              </TD>
              <TD className="max-w-96 truncate" title={event.detail}>
                {event.detail}
              </TD>
              <TD className="max-w-32 truncate">
                <Mono className="text-muted">{event.projectId ?? "—"}</Mono>
              </TD>
              <TD className="max-w-40 truncate">
                <Mono className="text-muted">{event.runId ?? "—"}</Mono>
              </TD>
              <TD className="max-w-32 truncate">
                <Mono className="text-muted">{event.sessionId ?? "—"}</Mono>
              </TD>
              <TD className="text-right">
                <Time value={event.at} />
              </TD>
            </TR>
          ))}
        </TBody>
      </Table>
    </TableWrap>
  );
}

function isEgress(event: SecurityEvent): boolean {
  return /egress|proxy|network|deny|denied|allow|connect/i.test(`${event.kind} ${event.detail}`);
}

function isGuardian(event: SecurityEvent): boolean {
  return /guardian|symlink|sweep|isolation|gate/i.test(`${event.kind} ${event.detail}`);
}

export default function SecurityPage(): React.ReactElement {
  const projectId = useQueryParam("project");
  const path = projectId === null ? "/api/security" : `/api/security?project=${encodeURIComponent(projectId)}`;
  const state = useApi<Src<SecurityPayload>>(path, 5000);
  const src = orUnavailable(state);

  return (
    <>
      <PageHeader
        title="Security"
        subtitle="GET /api/security · security_events + isolation gate results (read-only)"
        actions={
          <>
            <ProjectPicker param="project" value={projectId} placeholder="All projects" label="Project filter" />
            <SourceMeta
              at={src !== null && src.available ? src.at : null}
              stale={src !== null && src.available ? src.stale : undefined}
            />
          </>
        }
      />
      <SrcGate source={src} isEmpty={(data) => data.events.length === 0 && data.gateResults.length === 0}>
        {(data) => {
          const egress = data.events.filter(isEgress);
          const guardian = data.events.filter(isGuardian);
          const failedGates = data.gateResults.filter((gate) => !(gate.ok === 1 || gate.ok === true));
          return (
            <Stack>
              <Grid columns={4}>
                <Stat label="Security events" value={num(data.events.length)} hint="newest 100" />
                <Stat
                  label="Egress / proxy"
                  value={num(egress.length)}
                  hint="events whose kind or detail mentions egress, proxy or deny"
                  tone={egress.length > 0 ? "warn" : undefined}
                />
                <Stat
                  label="Gate results"
                  value={num(data.gateResults.length)}
                  hint={`${failedGates.length} failed`}
                  tone={failedGates.length > 0 ? "bad" : "ok"}
                />
                <Stat
                  label="Guardian / sweeps"
                  value={num(guardian.length)}
                  hint="guardian, symlink, isolation mentions"
                />
              </Grid>

              <Source<SecurityPayload>
                title="Security events"
                description="time, project, run, session, severity, kind, detail"
                source={src}
                isEmpty={(value) => value.events.length === 0}
                empty="No security events recorded yet."
                bodyClassName="p-0"
              >
                {() => <EventTable events={data.events} empty="No security events recorded yet." />}
              </Source>

              <Grid columns={2}>
                <Panel
                  title="Egress denies"
                  description="subset of security_events mentioning egress / proxy / deny"
                  at={src !== null && src.available ? src.at : null}
                  stale={src !== null && src.available ? src.stale : undefined}
                >
                  <EventTable events={egress} empty="No egress or proxy deny events recorded." />
                  <p className="mt-2 text-2xs text-muted">
                    The proxy allow/deny log has no JSON route; these rows are the security events that
                    name egress, proxy or deny.
                  </p>
                </Panel>

                <Panel
                  title="Guardian & symlink sweeps"
                  description="subset of security_events mentioning guardian, symlink, isolation or gate"
                  at={src !== null && src.available ? src.at : null}
                  stale={src !== null && src.available ? src.stale : undefined}
                >
                  <EventTable events={guardian} empty="No guardian or symlink sweep events recorded." />
                </Panel>
              </Grid>

              <Source<SecurityPayload>
                title="Isolation gate results"
                description="gate_results, newest first"
                source={src}
                isEmpty={(value) => value.gateResults.length === 0}
                empty="No gate results recorded yet."
                bodyClassName="p-0"
              >
                {() => (
                  <TableWrap>
                    <Table>
                      <THead>
                        <TR>
                          <TH>Check</TH>
                          <TH>Result</TH>
                          <TH>Detail</TH>
                          <TH>Project</TH>
                          <TH>Run</TH>
                          <TH className="text-right">At</TH>
                        </TR>
                      </THead>
                      <TBody>
                        {data.gateResults.map((gate: GateResult) => (
                          <TR key={gate.id}>
                            <TD>
                              <Mono>{gate.checkName}</Mono>
                            </TD>
                            <TD>
                              <Badge tone={gate.ok === 1 || gate.ok === true ? "ok" : "bad"}>
                                {gate.ok === 1 || gate.ok === true ? "pass" : "fail"}
                              </Badge>
                            </TD>
                            <TD className="max-w-96 truncate text-2xs text-muted" title={gate.detail ?? undefined}>
                              {gate.detail ?? "—"}
                            </TD>
                            <TD>
                              <Mono className="text-muted">{gate.projectId ?? "—"}</Mono>
                            </TD>
                            <TD className="max-w-40 truncate">
                              <Mono className="text-muted">{gate.runId ?? "—"}</Mono>
                            </TD>
                            <TD className="text-right">
                              <Time value={gate.at} />
                            </TD>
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
    </>
  );
}
