"use client";
import { BlockersInsights } from "@/components/insights";
import { OctagonAlert as PageIcon } from "lucide-react";

import Link from "next/link";
import { orUnavailable, useApi } from "@/lib/api";
import { PageHeader, Stat, Stack } from "@/components/page";
import { Mono, Panel, SourceMeta, SrcGate, Unavailable } from "@/components/source";
import { StateBadge } from "@/components/state";
import { Badge } from "@/components/ui/badge";
import { Table, TBody, TD, TH, THead, TR, TableWrap } from "@/components/ui/table";
import { num, shortId } from "@/lib/format";
import type { Blocker, Src } from "@/lib/types";

function BlockerTable({ rows, empty }: { rows: Blocker[]; empty: string }): React.ReactElement {
  if (rows.length === 0) return <p className="px-1 py-3 text-xs text-muted">{empty}</p>;
  return (
    <TableWrap>
      <Table>
        <THead>
          <TR>
            <TH>Project</TH>
            <TH>State</TH>
            <TH>Spec status</TH>
            <TH>Spec hash</TH>
            <TH>Reason</TH>
            <TH>Path</TH>
          </TR>
        </THead>
        <TBody>
          {rows.map((blocker) => (
            <TR key={blocker.id}>
              <TD>
                <Link href={`/projects?id=${encodeURIComponent(blocker.id)}`} className="font-medium">
                  {blocker.name}
                </Link>
              </TD>
              <TD>
                <StateBadge state={blocker.state} />
              </TD>
              <TD>
                {blocker.specStatus === null ? (
                  <span className="text-muted">—</span>
                ) : (
                  <Badge tone="neutral">{blocker.specStatus}</Badge>
                )}
              </TD>
              <TD>
                <Mono className="text-muted" title={blocker.specHash ?? undefined}>
                  {blocker.specHash === null ? "—" : shortId(blocker.specHash, 12)}
                </Mono>
              </TD>
              <TD className="max-w-96">
                {blocker.blockReason === null ? (
                  <span className="text-2xs text-muted">no BLOCKED reason recorded</span>
                ) : (
                  <span className="text-xs text-bad" title={blocker.blockReason}>
                    {blocker.blockReason}
                  </span>
                )}
              </TD>
              <TD className="max-w-64 truncate font-mono text-2xs text-muted" title={blocker.path}>
                {blocker.path}
              </TD>
            </TR>
          ))}
        </TBody>
      </Table>
    </TableWrap>
  );
}

export default function BlockersPage(): React.ReactElement {
  const state = useApi<Src<Blocker[]>>("/api/blockers", 5000);
  const src = orUnavailable(state);
  const rows = src !== null && src.available ? src.data : [];
  const approvals = rows.filter((row) => row.state === "awaiting_approval");
  const blocked = rows.filter((row) => row.state === "blocked");

  return (
    <>
      <PageHeader
        icon={PageIcon}
        title="Approvals & blockers"
        subtitle="GET /api/blockers · display only: approve by editing the spec's status line"
        actions={
          <SourceMeta
            at={src !== null && src.available ? src.at : null}
            stale={src !== null && src.available ? src.stale : undefined}
          />
        }
      />
      <div className="mb-6"><BlockersInsights project={null} /></div>
      <div className="mb-3 flex flex-wrap gap-2">
        <Stat label="Awaiting approval" value={num(approvals.length)} tone={approvals.length > 0 ? "warn" : undefined} />
        <Stat label="Blocked" value={num(blocked.length)} tone={blocked.length > 0 ? "bad" : undefined} />
      </div>
      <SrcGate source={src} isEmpty={(list) => list.length === 0} empty="Nothing is waiting: no project is awaiting approval or blocked.">
        {(list) => (
          <Stack>
            <Panel
              title="Awaiting approval"
              description="state = awaiting_approval"
              at={src !== null && src.available ? src.at : null}
              stale={src !== null && src.available ? src.stale : undefined}
              bodyClassName="p-0"
            >
              <BlockerTable rows={list.filter((row) => row.state === "awaiting_approval")} empty="No project is awaiting approval." />
            </Panel>
            <Panel
              title="Blocked"
              description="state = blocked · BLOCKED reason from the registry"
              at={src !== null && src.available ? src.at : null}
              stale={src !== null && src.available ? src.stale : undefined}
              bodyClassName="p-0"
            >
              <BlockerTable rows={list.filter((row) => row.state === "blocked")} empty="No project is blocked." />
            </Panel>
            <Panel title="How to approve" description="this dashboard never writes">
              <p className="text-xs text-muted">
                Edit the <Mono>Status:</Mono> line of the project&apos;s <Mono>dream_build.md</Mono> and run{" "}
                <Mono>force</Mono> again. If the registry itself is unreachable the list above is shown
                as unavailable rather than empty.
              </p>
              {src !== null && !src.available ? (
                <div className="mt-2">
                  <Unavailable reason={src.reason} />
                </div>
              ) : null}
            </Panel>
          </Stack>
        )}
      </SrcGate>
    </>
  );
}
