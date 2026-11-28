"use client";

import { orUnavailable, useApi } from "@/lib/api";
import { Grid, PageHeader, Stat, Stack } from "@/components/page";
import { Source, SourceMeta, SrcGate, Time } from "@/components/source";
import { QuotaBars } from "@/components/quota";
import { Badge } from "@/components/ui/badge";
import { Table, TBody, TD, TH, THead, TR, TableWrap } from "@/components/ui/table";
import { num } from "@/lib/format";
import type { Src, UsagePayload } from "@/lib/types";

export default function UsagePage(): React.ReactElement {
  const state = useApi<Src<UsagePayload>>("/api/usage", 60_000);
  const src = orUnavailable(state);

  return (
    <>
      <PageHeader
        title="Usage"
        subtitle="OpenCode Go quota windows (polled every 60 s server-side) and token totals from Hermes state.db"
        actions={
          <SourceMeta
            at={src !== null && src.available ? src.at : null}
            stale={src !== null && src.available ? src.stale : undefined}
          />
        }
      />
      <SrcGate source={src}>
        {(data) => (
          <Stack>
            <Grid columns={2}>
              <Source
                title="Quota windows"
                description="hermes usage --provider opencode-go --json · % used and reset time"
                source={data.quota}
                isEmpty={(quota) => quota.windows.length === 0}
                empty="No quota windows reported by hermes usage."
              >
                {(quota) => (
                  <div className="flex flex-col gap-2">
                    <QuotaBars data={quota} />
                    <div className="text-2xs text-muted">
                      fetched at <Time value={quota.fetched_at} />
                    </div>
                  </div>
                )}
              </Source>

              <Source
                title="Tokens — not quota"
                description="sum of Hermes session tokens across FORCE project homes, per day"
                source={data.tokens}
                isEmpty={(tokens) => tokens.days.length === 0}
                empty="No token rows in any project's Hermes state.db yet."
              >
                {(tokens) => (
                  <div className="flex flex-col gap-2">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <Badge tone="warn">tokens — not quota</Badge>
                      <span className="text-2xs text-muted">{tokens.label}</span>
                    </div>
                    <Grid columns={4}>
                      <Stat label="Input" value={num(tokens.total.input)} />
                      <Stat label="Output" value={num(tokens.total.output)} />
                      <Stat label="Cache read" value={num(tokens.total.cacheRead)} />
                      <Stat label="Reasoning" value={num(tokens.total.reasoning)} />
                    </Grid>
                    <TableWrap>
                      <Table>
                        <THead>
                          <TR>
                            <TH>Day</TH>
                            <TH className="text-right">Input</TH>
                            <TH className="text-right">Output</TH>
                            <TH className="text-right">Cache read</TH>
                            <TH className="text-right">Reasoning</TH>
                          </TR>
                        </THead>
                        <TBody>
                          {tokens.days.map((day) => (
                            <TR key={day.date}>
                              <TD>
                                <span className="font-mono text-2xs">{day.date}</span>
                              </TD>
                              <TD className="dash-numeric text-right">{num(day.input)}</TD>
                              <TD className="dash-numeric text-right">{num(day.output)}</TD>
                              <TD className="dash-numeric text-right">{num(day.cacheRead)}</TD>
                              <TD className="dash-numeric text-right">{num(day.reasoning)}</TD>
                            </TR>
                          ))}
                        </TBody>
                      </Table>
                    </TableWrap>
                  </div>
                )}
              </Source>
            </Grid>

            <div className="rounded-md border border-line bg-panel px-3 py-2 text-2xs text-muted">
              Quota comes from the provider&apos;s own window accounting. The token table is a local
              ledger from Hermes <span className="font-mono">state.db</span>, shown separately because
              tokens are not quota.
            </div>
          </Stack>
        )}
      </SrcGate>
    </>
  );
}
