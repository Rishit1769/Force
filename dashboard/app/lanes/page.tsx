"use client";
import { WorkerEfficiency } from "@/components/worker-efficiency";
import { LanesInsights } from "@/components/insights";
import { Rows3 as PageIcon } from "lucide-react";

import { orUnavailable, useApi } from "@/lib/api";
import { PageHeader } from "@/components/page";
import { Mono, Panel, Source, SourceMeta } from "@/components/source";
import { Badge } from "@/components/ui/badge";
import { Table, TBody, TD, TH, THead, TR, TableWrap } from "@/components/ui/table";
import { ago } from "@/lib/format";
import type { Lane, Src } from "@/lib/types";

function idle(last: string | null): string {
  if (last === null || last === "") return "—";
  const ms = Date.parse(last);
  if (!Number.isFinite(ms)) return "—";
  return ago(last);
}

export default function LanesPage(): React.ReactElement {
  const state = useApi<Src<Lane[]>>("/api/lanes", 5000);
  const src = orUnavailable(state);
  const lanes = src !== null && src.available ? src.data : [];

  return (
    <>
      <PageHeader
        icon={PageIcon}
        title="Lanes"
        subtitle="Persistent sessions, context growth, and lane rotation"
        actions={<SourceMeta at={src !== null && src.available ? src.at : null} stale={src !== null && src.available ? src.stale : undefined} />}
      />
      <div className="mb-6"><WorkerEfficiency /></div>
      <div className="mb-6"><LanesInsights /></div>
      <Source<Lane[]>
        title="Lane state files"
        description={`${lanes.length} file(s)`}
        source={src}
        isEmpty={(list) => list.length === 0}
        empty="No lane state files found under ~/.local/state/ds/lanes."
        bodyClassName="p-0"
      >
        {(list) => (
          <TableWrap>
            <Table>
              <THead>
                <TR>
                  <TH>Lane</TH>
                  <TH>Repo</TH>
                  <TH>Session</TH>
                  <TH>Tasks</TH>
                  <TH className="text-right">Idle</TH>
                  <TH>Last update</TH>
                  <TH>Failed</TH>
                  <TH>Lock</TH>
                  <TH>Key</TH>
                </TR>
              </THead>
              <TBody>
                {list.map((lane) => (
                  <TR key={lane.key}>
                    <TD className="font-medium">{lane.lane}</TD>
                    <TD className="max-w-64 truncate font-mono text-2xs text-muted" title={lane.root}>
                      {lane.root}
                    </TD>
                    <TD className="max-w-40 truncate">
                      <Mono className="text-muted">{lane.session ?? "—"}</Mono>
                    </TD>
                    <TD>
                      {lane.tasks === null ? (
                        <span className="text-muted">—</span>
                      ) : (
                        <Badge tone={lane.tasks.startsWith("4/4") || lane.tasks === "4" ? "ok" : "neutral"}>
                          {lane.tasks}
                        </Badge>
                      )}
                    </TD>
                    <TD className="dash-numeric whitespace-nowrap text-right">{idle(lane.last)}</TD>
                    <TD className="whitespace-nowrap">
                      <Mono className="text-muted">{lane.last ?? "—"}</Mono>
                    </TD>
                    <TD>
                      <Badge tone={lane.failed ? "bad" : "ok"}>{lane.failed ? "failed" : "clean"}</Badge>
                    </TD>
                    <TD>
                      <Badge tone={lane.locked ? "warn" : "neutral"}>{lane.locked ? "locked" : "free"}</Badge>
                    </TD>
                    <TD>
                      <Mono className="text-muted" title={lane.key}>
                        {lane.key}
                      </Mono>
                    </TD>
                  </TR>
                ))}
              </TBody>
            </Table>
          </TableWrap>
        )}
      </Source>
      <div className="mt-3">
        <Panel title="Source" description="lane env files are parsed as KEY=VALUE, never sourced">
          <p className="text-xs text-muted">
            Each row is one <Mono>*.env</Mono> file. Values are shown verbatim: this page never
            writes, locks or releases a lane.
          </p>
        </Panel>
      </div>
    </>
  );
}
