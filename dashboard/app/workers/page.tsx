"use client";
import { ProjectLink } from "@/components/project-link";
import { WorkersInsights } from "@/components/insights";
import { Bot as PageIcon } from "lucide-react";

import { useState } from "react";
import { orUnavailable, useApi, useQueryParam } from "@/lib/api";
import { Grid, PageHeader, Stat, Stack } from "@/components/page";
import { Mono, Panel, Source, SourceMeta, Time } from "@/components/source";
import { StateBadge } from "@/components/state";
import { ProjectPicker } from "@/components/project-picker";
import { Timeline, type TimelineRow } from "@/components/timeline";
import { WorkerCards } from "@/components/agents";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Table, TBody, TD, TH, THead, TR, TableWrap } from "@/components/ui/table";
import { duration, durationMs, num, tokensIn, workerTokens } from "@/lib/format";
import type { ScopedWorker, SessionToolCall, Src } from "@/lib/types";

export default function WorkersPage(): React.ReactElement {
  const projectId = useQueryParam("project");
  const path = projectId === null ? "/api/workers" : `/api/workers?project=${encodeURIComponent(projectId)}`;
  const state = useApi<Src<ScopedWorker[]>>(path, 5000);
  const src = orUnavailable(state);
  const [selected, setSelected] = useState<ScopedWorker | null>(null);

  const tools = useApi<Src<SessionToolCall[]>>(
    selected === null || selected.projectId === null
      ? null
      : `/api/workers/${encodeURIComponent(selected.projectId)}/${encodeURIComponent(selected.id)}/tools`,
    30_000,
  );

  const meta: { at: string | null; stale: boolean | undefined } =
    src !== null && src.available ? { at: src.at, stale: src.stale } : { at: null, stale: undefined };

  const sessions = src !== null && src.available ? src.data : [];
  const open = sessions.filter((session) => session.endedAt === null).length;
  const rows: TimelineRow[] = sessions.map((session) => ({
    id: session.id,
    label: session.title ?? session.id,
    sublabel: `${session.model ?? "model —"} · ${session.provider ?? "provider —"}`,
    start: session.startedAt,
    end: session.endedAt,
    open: session.endedAt === null,
    tone: session.endedAt === null ? "accent" : "ok",
    title: `${session.id} · tokens ${num(workerTokens(session))} · tool calls ${num(session.toolCallCount)} · ${tokensIn(session)}`,
  }));

  return (
    <>
      <PageHeader
        icon={PageIcon}
        title="Workers"
        subtitle="DeepSeek activity, session history, and resource use"
        actions={<SourceMeta at={meta.at} stale={meta.stale} />}
      />
      <div className="mb-3">
        <WorkerCards projectId={projectId} />
      </div>
      <div className="mb-6"><WorkersInsights project={projectId} /></div>
      <Stack>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <ProjectPicker param="project" value={projectId} placeholder="All projects" label="Project filter" />
          <div className="flex flex-wrap gap-2">
            <Stat label="Sessions" value={num(sessions.length)} />
            <Stat label="Open" value={num(open)} tone={open > 0 ? "accent" : undefined} />
          </div>
        </div>

        <Panel
          title="Session timeline"
          description="started_at → ended_at · open sessions striped to now"
          {...meta}
        >
          <Timeline rows={rows} emptyLabel="No worker sessions recorded for this project yet." />
        </Panel>

        <Source<ScopedWorker[]>
          title="Sessions"
          description="tokens in/out/cache/reasoning, calls, duration"
          source={src}
          isEmpty={(list) => list.length === 0}
          empty={
            projectId === null
              ? "No worker sessions recorded yet: no Hermes state.db under a registered project home or the main ~/.hermes with a matching cwd."
              : "No worker sessions recorded for this project yet."
          }
          bodyClassName="p-0"
        >
          {(list) => (
            <TableWrap>
              <Table>
                <THead>
                  <TR>
                    <TH>Session</TH>
                    <TH>Project</TH>
                    <TH>Model / provider</TH>
                    <TH>Started</TH>
                    <TH className="text-right">Duration</TH>
                    <TH className="text-right">Messages</TH>
                    <TH className="text-right">Tools</TH>
                    <TH className="text-right">API</TH>
                    <TH className="text-right">Tokens (in/out/cache/reasoning)</TH>
                    <TH>Ended</TH>
                    <TH className="text-right">Tools list</TH>
                  </TR>
                </THead>
                <TBody>
                  {list.map((session) => (
                    <TR key={`${session.projectId ?? "main"}-${session.id}`}>
                      <TD className="max-w-56">
                        <div className="truncate font-mono text-2xs" title={session.id}>
                          {session.id}
                        </div>
                        {session.title !== null ? (
                          <div className="truncate text-2xs text-muted" title={session.title}>
                            {session.title}
                          </div>
                        ) : null}
                      </TD>
                      <TD className="max-w-32 truncate text-2xs">
                        <ProjectLink id={session.projectId}>{session.projectName ?? "—"}</ProjectLink>
                        {session.mainHome ? (
                          <Badge tone="neutral" className="ml-1">
                            main
                          </Badge>
                        ) : null}
                      </TD>
                      <TD className="max-w-40 truncate text-2xs text-muted" title={`${session.model ?? ""} ${session.provider ?? ""}`}>
                        {session.model ?? "—"} · {session.provider ?? "—"}
                      </TD>
                      <TD>
                        <Time value={session.startedAt} />
                      </TD>
                      <TD className="dash-numeric whitespace-nowrap text-right">
                        {session.durationSec !== null
                          ? durationMs(session.durationSec * 1000)
                          : duration(session.startedAt, session.endedAt)}
                      </TD>
                      <TD className="dash-numeric text-right">{num(session.messageCount)}</TD>
                      <TD className="dash-numeric text-right">{num(session.toolCallCount)}</TD>
                      <TD className="dash-numeric text-right">{num(session.apiCallCount)}</TD>
                      <TD className="dash-numeric whitespace-nowrap text-right text-2xs" title={tokensIn(session)}>
                        {num(session.inputTokens)}/{num(session.outputTokens)}/{num(session.cacheReadTokens)}/
                        {num(session.reasoningTokens)}
                      </TD>
                      <TD>
                        {session.endedAt === null ? (
                          <StateBadge state="running" />
                        ) : (
                          <span className="text-2xs text-muted" title={session.endReason ?? undefined}>
                            {session.endReason ?? "ended"}
                          </span>
                        )}
                      </TD>
                      <TD className="text-right">
                        <Button
                          size="sm"
                          variant="ghost"
                          aria-label={`Show tool calls for session ${session.id}`}
                          disabled={session.projectId === null}
                          onClick={() => setSelected(session)}
                        >
                          tools
                        </Button>
                      </TD>
                    </TR>
                  ))}
                </TBody>
              </Table>
            </TableWrap>
          )}
        </Source>

        {selected !== null ? (
          <Panel
            title="Tool calls"
            description={`GET /api/workers/${selected.projectId}/${selected.id}/tools`}
            actions={
              <Button size="sm" variant="ghost" onClick={() => setSelected(null)} aria-label="Close tool calls">
                close
              </Button>
            }
          >
            <Grid columns={2}>
              <div className="text-xs">
                <div className="text-2xs uppercase tracking-wider text-muted">Session</div>
                <Mono>{selected.id}</Mono>
                <div className="mt-1 text-2xs text-muted">{tokensIn(selected)}</div>
              </div>
            </Grid>
            <div className="mt-2">
              {tools.data === null ? (
                <p className="text-xs text-muted">Reading…</p>
              ) : !tools.data.available ? (
                <p className="text-xs text-bad">Unavailable: {tools.data.reason}</p>
              ) : tools.data.data.length === 0 ? (
                <p className="text-xs text-muted">No tool calls recorded for this session.</p>
              ) : (
                <TableWrap>
                  <Table>
                    <THead>
                      <TR>
                        <TH>Tool</TH>
                        <TH className="text-right">At</TH>
                      </TR>
                    </THead>
                    <TBody>
                      {tools.data.data.map((call, index) => (
                        <TR key={`${call.name}-${index}`}>
                          <TD>
                            <Mono>{call.name}</Mono>
                          </TD>
                          <TD className="text-right">
                            <Time value={call.at} />
                          </TD>
                        </TR>
                      ))}
                    </TBody>
                  </Table>
                </TableWrap>
              )}
            </div>
          </Panel>
        ) : null}
      </Stack>
    </>
  );
}
