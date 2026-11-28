/** Presentation helpers. Pure functions only: no data fetching, no HTML. */

const NBSP = "\u00a0";

export function iso(value: string | null | undefined): string {
  if (value === null || value === undefined || value === "") return "—";
  return value;
}

/** `2026-11-28T10:14:03.917Z` -> `10:14:03` (local), with `MM-DD` when not today. */
export function clock(value: string | null | undefined): string {
  if (value === null || value === undefined || value === "") return "—";
  const ms = Date.parse(value);
  if (!Number.isFinite(ms)) return String(value).slice(0, 24);
  const d = new Date(ms);
  const pad = (n: number): string => String(n).padStart(2, "0");
  const time = `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
  const today = new Date();
  const sameDay =
    d.getFullYear() === today.getFullYear() &&
    d.getMonth() === today.getMonth() &&
    d.getDate() === today.getDate();
  return sameDay ? time : `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${time}`;
}

/** Short local date + time, e.g. `11-28 10:14`. */
export function stamp(value: string | null | undefined): string {
  if (value === null || value === undefined || value === "") return "—";
  const ms = Date.parse(value);
  if (!Number.isFinite(ms)) return String(value).slice(0, 24);
  const d = new Date(ms);
  const pad = (n: number): string => String(n).padStart(2, "0");
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** Compact relative age: `42s ago`, `12m ago`, `3h ago`, `5d ago`. */
export function ago(value: string | null | undefined, now: number = Date.now()): string {
  if (value === null || value === undefined || value === "") return "—";
  const ms = Date.parse(value);
  if (!Number.isFinite(ms)) return "—";
  const diff = now - ms;
  if (diff < 0) return `in ${span(-diff)}`;
  return `${span(diff)} ago`;
}

function span(ms: number): string {
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m}m`;
  const h = Math.round(m / 60);
  if (h < 48) return `${h}h`;
  return `${Math.round(h / 24)}d`;
}

/** Duration between two ISO stamps; an open interval ends at `now`. */
export function duration(
  start: string | null | undefined,
  end: string | null | undefined,
  now: number = Date.now(),
): string {
  if (start === null || start === undefined || start === "") return "—";
  const a = Date.parse(start);
  if (!Number.isFinite(a)) return "—";
  const b = end === null || end === undefined || end === "" ? now : Date.parse(end);
  if (!Number.isFinite(b)) return "—";
  return durationMs(Math.max(0, b - a));
}

export function durationMs(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return "—";
  const total = Math.round(ms / 1000);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) return `${h}h ${m}m`;
  if (m > 0) return `${m}m ${s}s`;
  return `${s}s`;
}

export function num(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return "—";
  return value.toLocaleString("en-US");
}

export function bytes(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return "—";
  if (value < 1024) return `${value}${NBSP}B`;
  const units = ["KB", "MB", "GB", "TB"];
  let size = value / 1024;
  let unit = 0;
  while (size >= 1024 && unit < units.length - 1) {
    size /= 1024;
    unit += 1;
  }
  return `${size < 10 ? size.toFixed(1) : Math.round(size)}${NBSP}${units[unit]}`;
}

/** Percent clamped to 0..100, returns null when unparseable. */
export function percent(value: unknown): number | null {
  const n = typeof value === "number" ? value : typeof value === "string" ? Number(value) : NaN;
  if (!Number.isFinite(n)) return null;
  return Math.min(100, Math.max(0, n));
}

export function tokensIn(worker: {
  inputTokens: number | null;
  outputTokens: number | null;
  cacheReadTokens: number | null;
  reasoningTokens: number | null;
}): string {
  return [
    `in ${num(worker.inputTokens)}`,
    `out ${num(worker.outputTokens)}`,
    `cache ${num(worker.cacheReadTokens)}`,
    `reasoning ${num(worker.reasoningTokens)}`,
  ].join(" · ");
}

export function sum(values: (number | null | undefined)[]): number {
  return values.reduce<number>((acc, v) => acc + (typeof v === "number" && Number.isFinite(v) ? v : 0), 0);
}

/** Total tokens for a worker row, used in timeline hover titles. */
export function workerTokens(worker: {
  inputTokens: number | null;
  outputTokens: number | null;
  cacheReadTokens: number | null;
  reasoningTokens: number | null;
}): number {
  return sum([
    worker.inputTokens,
    worker.outputTokens,
    worker.cacheReadTokens,
    worker.reasoningTokens,
  ]);
}

export function shortId(id: string, keep = 10): string {
  if (id.length <= keep) return id;
  return id.slice(0, keep);
}

/** Clamp `value` into [0, 1]; NaN becomes 0. */
export function frac(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(1, Math.max(0, value));
}

/** Split a log blob into lines; empty text yields no lines. */
export function splitLines(text: string | null | undefined): string[] {
  if (text === null || text === undefined || text === "") return [];
  return text.replace(/\r\n/g, "\n").split("\n").filter((line, index, all) => line !== "" || index < all.length - 1);
}
