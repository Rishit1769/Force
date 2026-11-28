"use client";

import { clock, frac, stamp } from "@/lib/format";
import { cn } from "@/lib/utils";
import type { Tone } from "@/components/state";

export interface TimelineRow {
  id: string;
  label: string;
  sublabel?: string;
  start: string | null;
  end: string | null;
  /** Still running: bar ends at "now" and is striped. */
  open: boolean;
  tone: Tone;
  /** Native hover tooltip: session id, tokens, tool calls. */
  title: string;
}

function fill(tone: Tone): string {
  switch (tone) {
    case "ok":
      return "bg-ok/70 border-ok";
    case "bad":
      return "bg-bad/70 border-bad";
    case "warn":
      return "bg-warn/70 border-warn";
    case "idle":
      return "bg-idle/60 border-idle";
    case "accent":
      return "bg-accent/55 border-accent";
    default:
      return "bg-muted/40 border-muted";
  }
}

/**
 * Horizontal lanes over one visible window, plain CSS positioning.
 * Open bars end at `now` and carry the striped background.
 */
export function Timeline({
  rows,
  now = Date.now(),
  emptyLabel = "No sessions to place on a timeline.",
}: {
  rows: TimelineRow[];
  now?: number;
  emptyLabel?: string;
}): React.ReactElement {
  const placed = rows
    .map((row) => {
      const start = row.start === null ? Number.NaN : Date.parse(row.start);
      const end = row.end === null ? now : Date.parse(row.end);
      return { row, start, end: Number.isFinite(end) ? end : now };
    })
    .filter((item) => Number.isFinite(item.start));

  if (placed.length === 0) {
    return <p className="px-1 py-3 text-xs text-muted">{emptyLabel}</p>;
  }

  let min = placed[0].start;
  let max = placed[0].end;
  for (const item of placed) {
    if (item.start < min) min = item.start;
    if (item.end > max) max = item.end;
  }
  if (!Number.isFinite(min) || !Number.isFinite(max) || max - min < 1000) {
    max = min + 60_000;
  }
  const span = max - min;
  const ticks = [0, 0.25, 0.5, 0.75, 1];

  return (
    <div className="flex flex-col gap-1">
      <div className="flex items-center gap-2 pl-1">
        <div className="hidden w-40 shrink-0 md:block" />
        <div className="relative h-4 flex-1">
          {ticks.map((t) => (
            <span
              key={t}
              className="absolute top-0 -translate-x-1/2 font-mono text-2xs text-muted first:translate-x-0 last:-translate-x-full"
              style={{ left: `${t * 100}%` }}
            >
              {clock(new Date(min + span * t).toISOString())}
            </span>
          ))}
        </div>
      </div>

      <ul className="flex flex-col gap-px">
        {placed.map(({ row, start, end }) => {
          const left = frac((start - min) / span) * 100;
          const width = Math.max(1.2, frac((end - start) / span) * 100);
          return (
            <li key={row.id} className="flex items-center gap-2 rounded px-1 py-0.5 hover:bg-panel-2/60">
              <div className="w-24 shrink-0 md:w-40">
                <div className="truncate text-2xs text-fg" title={`${row.label} ${row.sublabel ?? ""}`}>
                  {row.label}
                </div>
                {row.sublabel !== undefined ? (
                  <div className="truncate font-mono text-2xs text-muted">{row.sublabel}</div>
                ) : null}
              </div>
              <div className="relative h-4 min-w-0 flex-1 overflow-hidden rounded-sm bg-ink">
                <span
                  aria-hidden="true"
                  className="absolute inset-y-0 left-1/4 w-px bg-line"
                />
                <span aria-hidden="true" className="absolute inset-y-0 left-1/2 w-px bg-line" />
                <span aria-hidden="true" className="absolute inset-y-0 left-3/4 w-px bg-line" />
                <div
                  title={row.title}
                  className={cn(
                    "absolute inset-y-0.5 rounded-sm border",
                    fill(row.tone),
                    row.open ? "dash-stripes" : "",
                  )}
                  style={{ left: `${left}%`, width: `${Math.min(100 - left, width)}%` }}
                />
              </div>
              <div className="hidden w-28 shrink-0 text-right md:block">
                <span className="font-mono text-2xs text-muted" title={row.end ?? "open"}>
                  {row.open ? "open" : stamp(row.end)}
                </span>
              </div>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
