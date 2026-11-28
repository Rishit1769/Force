"use client";

import { ago, num, percent, stamp } from "@/lib/format";
import type { UsageData, UsageWindow } from "@/lib/types";
import { cn } from "@/lib/utils";

function labelOf(window: UsageWindow, index: number): string {
  for (const key of ["label", "name", "window", "period"]) {
    const value = window[key];
    if (typeof value === "string" && value.trim() !== "") return value;
  }
  return `window ${index + 1}`;
}

function percentOf(window: UsageWindow): number | null {
  for (const key of ["used_percent", "usedPercent", "used_pct", "percent"]) {
    const value = percent(window[key]);
    if (value !== null) return value;
  }
  const used = window.used;
  const limit = window.limit;
  if (typeof used === "number" && typeof limit === "number" && limit > 0) {
    return percent((used / limit) * 100);
  }
  return null;
}

function resetOf(window: UsageWindow): string | null {
  for (const key of ["resets_at", "resetsAt", "reset_at", "resetAt"]) {
    const value = window[key];
    if (typeof value === "string" && value.trim() !== "") return value;
  }
  return null;
}

export function QuotaBars({ data }: { data: UsageData }): React.ReactElement {
  if (data.windows.length === 0) {
    return <p className="px-1 py-2 text-xs text-muted">No quota windows reported by hermes usage.</p>;
  }
  return (
    <ul className="flex flex-col gap-2">
      {data.windows.map((window, index) => {
        const used = percentOf(window);
        const reset = resetOf(window);
        const heavy = used !== null && used >= 90;
        return (
          <li key={`${labelOf(window, index)}-${index}`} className="flex flex-col gap-1">
            <div className="flex items-baseline justify-between gap-2 text-2xs">
              <span className="truncate text-fg">{labelOf(window, index)}</span>
              <span className={cn("dash-numeric shrink-0", heavy ? "text-bad" : "text-muted")}>
                {used === null ? "used % unavailable" : `${num(Math.round(used))}% used`}
              </span>
            </div>
            <div
              role="progressbar"
              aria-label={`${labelOf(window, index)} quota used`}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={used === null ? undefined : Math.round(used)}
              className="h-1.5 w-full overflow-hidden rounded-full bg-line"
            >
              <div
                className={cn("h-full rounded-full", heavy ? "bg-bad" : used !== null && used > 70 ? "bg-warn" : "bg-accent")}
                style={{ width: `${used ?? 0}%` }}
              />
            </div>
            <div className="flex items-center justify-between gap-2 font-mono text-2xs text-muted">
              <span>{reset === null ? "reset time not reported" : `resets ${stamp(reset)} (${ago(reset)})`}</span>
              {reset !== null ? <span className="hidden md:inline">{reset}</span> : null}
            </div>
          </li>
        );
      })}
    </ul>
  );
}
