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
      <div role="tablist" aria-label={label} className="flex flex-wrap gap-1 border-b border-line">
        {tabs.map((tab) => {
          const selected = current?.id === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              role="tab"
              id={`tab-${tab.id}`}
              aria-selected={selected}
              aria-controls={`panel-${tab.id}`}
              onClick={() => setActive(tab.id)}
              className={cn(
                "-mb-px border-b-2 px-2.5 py-1.5 text-xs transition-colors",
                selected
                  ? "border-accent text-fg"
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
