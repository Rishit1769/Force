"use client";

import { useEffect, useRef } from "react";
import { cn } from "@/lib/utils";

/**
 * Monospace log view. Lines are rendered as text nodes (never HTML) and are
 * already redacted server-side.
 */
export function LogPane({
  lines,
  maxHeight = "24rem",
  autoScroll = true,
  empty = "No lines.",
  className,
}: {
  lines: string[];
  maxHeight?: string;
  autoScroll?: boolean;
  empty?: string;
  className?: string;
}): React.ReactElement {
  const ref = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!autoScroll) return;
    const node = ref.current;
    if (node !== null) node.scrollTop = node.scrollHeight;
  }, [lines, autoScroll]);

  if (lines.length === 0) {
    return <p className="px-1 py-2 text-xs text-muted">{empty}</p>;
  }

  return (
    <div
      ref={ref}
      tabIndex={0}
      role="log"
      aria-label="log lines"
      style={{ maxHeight }}
      className={cn(
        "overflow-auto rounded border border-line bg-ink px-2 py-1.5 font-mono text-2xs leading-[1.35] text-fg/90",
        className,
      )}
    >
      {lines.map((line, index) => (
        <div key={index} className="whitespace-pre-wrap break-all">
          <span aria-hidden="true" className="mr-2 inline-block w-8 shrink-0 select-none text-right text-idle">
            {index + 1}
          </span>
          {line === "" ? "\u00a0" : line}
        </div>
      ))}
    </div>
  );
}
