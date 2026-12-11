"use client";
import { useEffect, useRef, useState } from "react";
import { time, Empty } from "./ui";
import type { LogLine } from "@/lib/model";

export const LINE_HEIGHT = 18;
const WRAPPED_LIMIT = 1500;

/**
 * Plain-text log lines. Without wrapping only the visible rows are rendered;
 * wrapped rows vary in height, so that mode renders the newest lines only.
 * Content is always a text node, never markup.
 */
export function LogView({ lines, wrap, follow, onUserScroll, selected, range, onSelect }: {
  lines: LogLine[]; wrap: boolean; follow: boolean; onUserScroll?: () => void; selected?: number | null;
  /** Inclusive line-number range highlighted for copying. */
  range?: [number, number] | null; onSelect?: (line: LogLine, extend: boolean) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [view, setView] = useState({ top: 0, height: 600 });

  useEffect(() => {
    const node = ref.current;
    if (!node) return;
    const observer = new ResizeObserver(() => setView(v => ({ ...v, height: node.clientHeight })));
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    const node = ref.current;
    if (follow && node) node.scrollTop = node.scrollHeight;
  }, [follow, lines, wrap, view.height]);

  const first = wrap ? Math.max(0, lines.length - WRAPPED_LIMIT) : Math.max(0, Math.floor(view.top / LINE_HEIGHT) - 20);
  const last = wrap ? lines.length : Math.min(lines.length, first + Math.ceil(view.height / LINE_HEIGHT) + 40);

  return (
    <div className="logview" ref={ref} tabIndex={0} data-wrap={wrap} aria-label="Log output"
      onScroll={event => {
        const node = event.currentTarget;
        setView({ top: node.scrollTop, height: node.clientHeight });
        if (follow && node.scrollHeight - node.scrollTop - node.clientHeight > 2 * LINE_HEIGHT) onUserScroll?.();
      }}>
      {lines.length === 0 && <Empty>No matching lines.</Empty>}
      {wrap && first > 0 && <p className="empty">{first} earlier lines are hidden while wrapping is on.</p>}
      <div style={wrap ? undefined : { height: lines.length * LINE_HEIGHT, position: "relative" }}>
        <div style={wrap ? undefined : { position: "absolute", top: first * LINE_HEIGHT, minWidth: "100%" }}>
          {lines.slice(first, last).map(line => (
            <div key={line.n} className="logline" aria-selected={selected === line.n || (!!range && line.n >= range[0] && line.n <= range[1])}
              onClick={event => onSelect?.(line, event.shiftKey)}>
              <span className="ln">{line.n + 1}</span>
              {line.at !== null && <span className="at">{time(line.at)}</span>}
              {line.type !== null && <span className="type">{line.type}</span>}
              <span className="text">{line.raw}</span>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
