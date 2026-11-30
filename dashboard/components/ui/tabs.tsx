"use client";

import { useState } from "react";
import { cn } from "@/lib/utils";

export interface TabItem {
  id: string;
  label: string;
  count?: number;
  content: React.ReactNode;
}

export function Tabs({
  tabs,
  initial,
  className,
  label,
}: {
  tabs: TabItem[];
  initial?: string;
  className?: string;
  label: string;
}): React.ReactElement {
  const [active, setActive] = useState<string>(initial ?? tabs[0]?.id ?? "");
  const current = tabs.find((tab) => tab.id === active) ?? tabs[0];
  return (
    <div className={cn("flex flex-col gap-2", className)}>
      <div role="tablist" aria-label={label} className="flex flex-wrap gap-1 rounded-xl border border-line bg-panel-2 p-1">
        {tabs.map((tab, index) => {
          const selected = current?.id === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              role="tab"
              id={`tab-${tab.id}`}
              aria-selected={selected}
              aria-controls={`panel-${tab.id}`}
              tabIndex={selected ? 0 : -1}
              onClick={() => setActive(tab.id)}
              onKeyDown={event => {
                const next = event.key === "ArrowRight" ? (index + 1) % tabs.length :
                  event.key === "ArrowLeft" ? (index + tabs.length - 1) % tabs.length :
                  event.key === "Home" ? 0 : event.key === "End" ? tabs.length - 1 : null;
                if (next === null) return;
                event.preventDefault();
                setActive(tabs[next].id);
                event.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>('[role="tab"]')[next]?.focus();
              }}
              className={cn(
                "rounded-lg border px-3 py-2 text-xs transition-colors",
                selected
                  ? "border-accent/30 bg-accent/15 text-fg"
                  : "border-transparent text-muted hover:text-fg",
              )}
            >
              {tab.label}
              {tab.count !== undefined ? (
                <span className="ml-1.5 dash-numeric text-2xs text-muted">{tab.count}</span>
              ) : null}
            </button>
          );
        })}
      </div>
      {current !== undefined ? (
        <div role="tabpanel" id={`panel-${current.id}`} aria-labelledby={`tab-${current.id}`}>
          {current.content}
        </div>
      ) : null}
    </div>
  );
}
