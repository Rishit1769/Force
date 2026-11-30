"use client";
/**
 * Reusable chart kit on Recharts. Every chart takes plain rows, renders
 * responsively, uses the design tokens and shows compact numbers. Containers
 * handle loading (skeleton), empty and unavailable states uniformly.
 */
import { useEffect, useId, useState } from "react";
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Legend,
  Line,
  LineChart,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
  type TooltipProps,
} from "recharts";
import { Info } from "lucide-react";

import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { EmptyState, Skeleton } from "@/components/page";
import { cn } from "@/lib/utils";

export const SERIES_COLORS = ["var(--color-c1)", "var(--color-c2)", "var(--color-c3)", "var(--color-c4)", "var(--color-c5)", "var(--color-c6)", "var(--color-c7)"];

// ---------------------------------------------------------------- formatting

export function compact(value: number | null | undefined, digits = 1): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return "—";
  const abs = Math.abs(value);
  const fmt = (n: number, s: string): string => `${Number(n.toFixed(digits))}${s}`;
  if (abs >= 1e9) return fmt(value / 1e9, "B");
  if (abs >= 1e6) return fmt(value / 1e6, "M");
  if (abs >= 1e3) return fmt(value / 1e3, "k");
  return Number.isInteger(value) ? String(value) : value.toFixed(digits);
}

export function bytesCompact(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return "—";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let v = value;
  let i = 0;
  while (Math.abs(v) >= 1024 && i < units.length - 1) { v /= 1024; i++; }
  return `${v >= 100 || i === 0 ? Math.round(v) : v.toFixed(1)} ${units[i]}`;
}

export function pct(value: number | null | undefined, digits = 0): string {
  return value === null || value === undefined || !Number.isFinite(value) ? "—" : `${value.toFixed(digits)}%`;
}

/** Tick formatter that adapts to the bucket size. */
export function timeTick(bucketMs: number): (t: number) => string {
  return (t: number) => {
    const d = new Date(t);
    if (bucketMs >= 24 * 3600_000) return d.toLocaleDateString(undefined, { month: "short", day: "numeric" });
    if (bucketMs >= 3 * 3600_000) return `${d.toLocaleDateString(undefined, { month: "short", day: "numeric" })} ${String(d.getHours()).padStart(2, "0")}h`;
    return d.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
  };
}

export function fullTime(t: number): string {
  return new Date(t).toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", second: "2-digit" });
}

// ---------------------------------------------------------------- container

export interface ChartCardProps {
  title: string;
  description?: string;
  /** Short note on how the numbers are derived (shown in a hover tooltip). */
  note?: string;
  actions?: React.ReactNode;
  loading?: boolean;
  unavailable?: string | null;
  empty?: boolean;
  emptyText?: string;
  height?: number;
  className?: string;
  children: React.ReactNode;
}

export function ChartCard({ title, description, note, actions, loading, unavailable, empty, emptyText, height = 220, className, children }: ChartCardProps): React.ReactElement {
  let body: React.ReactNode;
  if (loading === true) body = <Skeleton className="w-full" />;
  else if (unavailable != null) body = <div className="force-chart-empty" role="status"><EmptyState icon={Info} title="Unavailable">{unavailable}</EmptyState></div>;
  else if (empty === true) body = <div className="force-chart-empty"><EmptyState title="No data in this range">{emptyText}</EmptyState></div>;
  else body = children;
  return (
    <Card className={cn("flex min-w-0 flex-col", className)}>
      <CardHeader>
        <div className="min-w-0">
          <div className="flex items-center gap-1.5">
            <CardTitle>{title}</CardTitle>
            {note !== undefined ? (
              <span tabIndex={0} className="group relative inline-flex cursor-help text-faint" aria-label={note}><Info className="size-3.5" aria-hidden="true" /><span aria-hidden="true" className="glass-tooltip absolute top-full left-0 z-20 mt-2 hidden w-[min(244px,55vw)] px-3 py-2 text-xs font-normal text-fg group-hover:block group-focus:block">{note}</span></span>
            ) : null}
          </div>
          {description !== undefined ? <CardDescription>{description}</CardDescription> : null}
        </div>
        {actions !== undefined ? <div className="flex items-center gap-1.5">{actions}</div> : null}
      </CardHeader>
      <CardContent className="min-w-0 flex-1">
        <div style={{ height }} className={loading === true ? "flex" : undefined}>{body}</div>
      </CardContent>
    </Card>
  );
}

// ---------------------------------------------------------------- tooltip

type Fmt = (value: number) => string;

function ChartTooltip({ active, payload, label, formatter, labelFormatter }: TooltipProps<number, string> & { formatter?: Fmt; labelFormatter?: (l: number | string) => string }): React.ReactElement | null {
  if (active !== true || payload === undefined || payload.length === 0) return null;
  const rows = payload.filter((p) => p.value !== undefined && p.value !== null);
  return (
    <div className="glass-tooltip min-w-36 px-3 py-2.5 text-xs">
      {label !== undefined ? <div className="mb-1 font-medium text-fg">{labelFormatter !== undefined ? labelFormatter(label as number) : String(label)}</div> : null}
      {rows.map((p) => (
        <div key={String(p.dataKey)} className="flex items-center justify-between gap-3">
          <span className="flex items-center gap-1.5 text-muted">
            <span className="size-2 rounded-sm" style={{ background: p.color }} aria-hidden="true" />
            {p.name}
          </span>
          <span className="font-mono text-fg">{formatter !== undefined ? formatter(Number(p.value)) : compact(Number(p.value))}</span>
        </div>
      ))}
    </div>
  );
}

export interface SeriesDef { key: string; label: string; color?: string }

const axisProps = { stroke: "var(--color-line-2)", tickLine: false, axisLine: false } as const;

// ---------------------------------------------------------------- charts

export function TimeAreaChart({ data, series, bucketMs, stacked = true, format = compact, yLabel }: {
  data: Record<string, number>[]; series: SeriesDef[]; bucketMs: number; stacked?: boolean; format?: Fmt; yLabel?: string;
}): React.ReactElement {
  const fillId = useId().replace(/[^a-zA-Z0-9_-]/g, "");
  return (
    <ResponsiveContainer width="100%" height="100%">
      <AreaChart accessibilityLayer data={data} margin={{ top: 4, right: 8, left: 0, bottom: 0 }}>
        <defs>
          {series.map((series, index) => {
            const color = series.color ?? SERIES_COLORS[index % SERIES_COLORS.length];
            return <linearGradient key={series.key} id={fillId + "-" + index} x1="0" x2="0" y1="0" y2="1">
              <stop offset="0%" stopColor={color} stopOpacity={stacked ? .52 : .35} />
              <stop offset="100%" stopColor={color} stopOpacity={.035} />
            </linearGradient>;
          })}
        </defs>
        <CartesianGrid stroke="var(--color-line)" vertical={false} />
        <XAxis dataKey="t" type="number" scale="time" domain={["dataMin", "dataMax"]} tickFormatter={timeTick(bucketMs)} minTickGap={36} {...axisProps} />
        <YAxis tickFormatter={(v: number) => format(v)} width={46} {...axisProps} label={yLabel === undefined ? undefined : { value: yLabel, angle: -90, position: "insideLeft", fill: "var(--color-faint)", fontSize: 10 }} />
        <Tooltip content={<ChartTooltip formatter={format} labelFormatter={(l) => fullTime(Number(l))} />} />
        <Legend iconType="square" iconSize={8} wrapperStyle={{ fontSize: 11 }} />
        {series.map((s, i) => (
          <Area key={s.key} type="monotone" dataKey={s.key} name={s.label} stackId={stacked ? "a" : undefined}
            stroke={s.color ?? SERIES_COLORS[i % SERIES_COLORS.length]} fill={`url(#${fillId}-${i})`}
            strokeWidth={1.8} isAnimationActive={false} connectNulls />
        ))}
      </AreaChart>
    </ResponsiveContainer>
  );
}

export function TimeLineChart({ data, series, bucketMs, format = compact, domain, step = false }: {
  data: Record<string, number>[]; series: SeriesDef[]; bucketMs: number; format?: Fmt; domain?: [number, number]; step?: boolean;
}): React.ReactElement {
  return (
    <ResponsiveContainer width="100%" height="100%">
      <LineChart accessibilityLayer data={data} margin={{ top: 4, right: 8, left: 0, bottom: 0 }}>
        <CartesianGrid stroke="var(--color-line)" vertical={false} />
        <XAxis dataKey="t" type="number" scale="time" domain={["dataMin", "dataMax"]} tickFormatter={timeTick(bucketMs)} minTickGap={36} {...axisProps} />
        <YAxis tickFormatter={(v: number) => format(v)} width={46} domain={domain} allowDecimals={false} {...axisProps} />
        <Tooltip content={<ChartTooltip formatter={format} labelFormatter={(l) => fullTime(Number(l))} />} />
        <Legend iconType="plainline" iconSize={10} wrapperStyle={{ fontSize: 11 }} />
        {series.map((s, i) => (
          <Line key={s.key} type={step ? "stepAfter" : "monotone"} dataKey={s.key} name={s.label} stroke={s.color ?? SERIES_COLORS[i % SERIES_COLORS.length]}
            strokeWidth={1.75} dot={false} isAnimationActive={false} connectNulls />
        ))}
      </LineChart>
    </ResponsiveContainer>
  );
}

export function TimeBarChart({ data, series, bucketMs, format = compact, stacked = true }: {
  data: Record<string, number>[]; series: SeriesDef[]; bucketMs: number; format?: Fmt; stacked?: boolean;
}): React.ReactElement {
  return (
    <ResponsiveContainer width="100%" height="100%">
      <BarChart accessibilityLayer data={data} margin={{ top: 4, right: 8, left: 0, bottom: 0 }}>
        <CartesianGrid stroke="var(--color-line)" vertical={false} />
        <XAxis dataKey="t" tickFormatter={timeTick(bucketMs)} minTickGap={36} {...axisProps} />
        <YAxis tickFormatter={(v: number) => format(v)} width={46} allowDecimals={false} {...axisProps} />
        <Tooltip content={<ChartTooltip formatter={format} labelFormatter={(l) => fullTime(Number(l))} />} />
        <Legend iconType="square" iconSize={8} wrapperStyle={{ fontSize: 11 }} />
        {series.map((s, i) => (
          <Bar key={s.key} dataKey={s.key} name={s.label} stackId={stacked ? "a" : undefined} fill={s.color ?? SERIES_COLORS[i % SERIES_COLORS.length]}
            radius={stacked && i < series.length - 1 ? 0 : [5, 5, 0, 0]} isAnimationActive={false} maxBarSize={28} />
        ))}
      </BarChart>
    </ResponsiveContainer>
  );
}

/** Horizontal bars for categorical comparisons (top N). */
export function HBarChart({ data, series, categoryKey = "name", format = compact, stacked = true }: {
  data: Record<string, unknown>[]; series: SeriesDef[]; categoryKey?: string; format?: Fmt; stacked?: boolean;
}): React.ReactElement {
  return (
    <ResponsiveContainer width="100%" height="100%">
      <BarChart accessibilityLayer data={data} layout="vertical" margin={{ top: 0, right: 12, left: 4, bottom: 0 }}>
        <CartesianGrid stroke="var(--color-line)" horizontal={false} />
        <XAxis type="number" tickFormatter={(v: number) => format(v)} {...axisProps} />
        <YAxis type="category" dataKey={categoryKey} width={118} interval={0} tick={{ fontSize: 10.5 }} tickFormatter={(v: string) => (v.length > 18 ? `${v.slice(0, 17)}…` : v)} {...axisProps} />
        <Tooltip content={<ChartTooltip formatter={format} />} />
        {series.length > 1 ? <Legend iconType="square" iconSize={8} wrapperStyle={{ fontSize: 11 }} /> : null}
        {series.map((s, i) => (
          <Bar key={s.key} dataKey={s.key} name={s.label} stackId={stacked ? "a" : undefined} fill={s.color ?? SERIES_COLORS[i % SERIES_COLORS.length]} radius={stacked && i < series.length - 1 ? 0 : [0, 5, 5, 0]} isAnimationActive={false} maxBarSize={16} />
        ))}
      </BarChart>
    </ResponsiveContainer>
  );
}

export function DonutChart({ data, format = compact, centerLabel, centerValue }: {
  data: { name: string; value: number; color?: string }[]; format?: Fmt; centerLabel?: string; centerValue?: string;
}): React.ReactElement {
  const total = data.reduce((n, d) => n + d.value, 0);
  return (
    <div className="flex h-full min-w-0 items-center gap-3">
      <div className="relative h-full min-w-0 flex-1">
        <ResponsiveContainer width="100%" height="100%">
          <PieChart accessibilityLayer>
            <Pie data={data} dataKey="value" nameKey="name" innerRadius="62%" outerRadius="92%" cornerRadius={4} paddingAngle={data.length > 1 ? 2 : 0} stroke="none" isAnimationActive={false}>
              {data.map((d, i) => <Cell key={d.name} fill={d.color ?? SERIES_COLORS[i % SERIES_COLORS.length]} />)}
            </Pie>
            <Tooltip content={<ChartTooltip formatter={format} />} />
          </PieChart>
        </ResponsiveContainer>
        <div className="pointer-events-none absolute inset-0 grid place-items-center text-center">
          <div>
            <div className="font-mono text-sm font-semibold text-fg">{centerValue ?? format(total)}</div>
            {centerLabel !== undefined ? <div className="text-2xs text-muted">{centerLabel}</div> : null}
          </div>
        </div>
      </div>
      <ul className="min-w-0 max-w-[48%] space-y-1 text-2xs">
        {data.map((d, i) => (
          <li key={d.name} className="flex min-w-0 items-center gap-1.5">
            <span className="size-2 shrink-0 rounded-sm" style={{ background: d.color ?? SERIES_COLORS[i % SERIES_COLORS.length] }} aria-hidden="true" />
            <span className="min-w-0 truncate text-muted" title={d.name}>{d.name}</span>
            <span className="ml-auto pl-2 font-mono text-fg">{total > 0 ? `${Math.round((d.value / total) * 100)}%` : "—"}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

export function Sparkline({ data, dataKey, color = "var(--color-c1)" }: { data: Record<string, number>[]; dataKey: string; color?: string }): React.ReactElement {
  if (data.length < 2) return <div className="h-full" />;
  return (
    <ResponsiveContainer width="100%" height="100%">
      <AreaChart data={data} margin={{ top: 2, right: 0, left: 0, bottom: 0 }}>
        <Area type="monotone" dataKey={dataKey} stroke={color} fill={color} fillOpacity={0.15} strokeWidth={1.25} dot={false} isAnimationActive={false} />
      </AreaChart>
    </ResponsiveContainer>
  );
}

// ---------------------------------------------------------------- timeline (Gantt)

export interface TimelineItem {
  id: string;
  lane: string;
  label: string;
  start: number;
  end: number | null;
  tone?: "ok" | "bad" | "warn" | "accent" | "idle" | "cyan" | "indigo";
  detail?: string;
}

const TONE_BG: Record<NonNullable<TimelineItem["tone"]>, string> = {
  ok: "bg-ok/70", bad: "bg-bad/70", warn: "bg-warn/70", accent: "bg-accent/75", idle: "bg-idle/60", cyan: "bg-cyan/70", indigo: "bg-indigo/75",
};

/** Horizontal execution timeline: one row per lane, bars by start/end; open bars run to now. */
export function ExecutionTimeline({ items, from, to, now, emptyText = "No executions in this range." }: {
  items: TimelineItem[]; from: number; to: number; now: number; emptyText?: string;
}): React.ReactElement {
  const lanes = [...new Set(items.map((i) => i.lane))];
  const span = Math.max(1, to - from);
  const ticks = 5;
  if (items.length === 0) return <EmptyState title={emptyText} />;
  return (
    <div className="min-w-0 text-2xs" role="figure" aria-label="Execution timeline">
      <div className="relative mr-6 ml-26 h-5 border-b border-line sm:ml-32">
        {Array.from({ length: ticks + 1 }, (_, k) => (
          <span key={k} className={cn("absolute whitespace-nowrap text-faint", k === 0 ? "translate-x-0" : "-translate-x-1/2", k % 2 === 1 && "hidden sm:block")} style={{ left: `${(k / ticks) * 100}%` }}>
            {timeTick(span / ticks)(from + (span * k) / ticks)}
          </span>
        ))}
      </div>
      <div className="max-h-80 overflow-y-auto">
        {lanes.map((lane) => (
          <div key={lane} className="mr-6 flex items-center border-b border-line/60 py-1.5">
            <div className="w-26 shrink-0 truncate pr-2 text-muted sm:w-32" title={lane}>{lane}</div>
            <div className="relative h-4 min-w-0 flex-1">
              {items.filter((i) => i.lane === lane).map((item) => {
                const s = Math.max(from, item.start);
                const e = Math.min(to, item.end ?? now);
                if (e < from || s > to) return null;
                const left = ((s - from) / span) * 100;
                const width = Math.max(0.6, ((e - s) / span) * 100);
                return (
                  <div
                    key={item.id}
                    className={cn("absolute top-0.5 h-3 rounded-full", TONE_BG[item.tone ?? "accent"], item.end === null ? "ring-1 ring-accent/70" : undefined)}
                    style={{ left: `${left}%`, width: `${width}%` }}
                    title={`${item.label}\n${fullTime(item.start)} → ${item.end === null ? "running" : fullTime(item.end)}${item.detail ? `\n${item.detail}` : ""}`}
                  />
                );
              })}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

/** Progress ring for a single ratio (e.g. quota windows). */
export function Ring({ value, label, sub, tone }: { value: number | null; label: string; sub?: React.ReactNode; tone?: "ok" | "warn" | "bad" }): React.ReactElement {
  const v = value === null ? 0 : Math.max(0, Math.min(100, value));
  const color = tone === "bad" ? "var(--color-bad)" : tone === "warn" ? "var(--color-warn)" : "var(--color-ok)";
  return (
    <div className="flex items-center gap-3">
      <div className="relative size-16 shrink-0">
        <svg viewBox="0 0 36 36" className="size-16 -rotate-90" aria-hidden="true">
          <circle cx="18" cy="18" r="15.5" fill="none" stroke="var(--color-line-2)" strokeWidth="3.5" />
          {v > 0 && <circle cx="18" cy="18" r="15.5" fill="none" stroke={color} strokeWidth="3.5" strokeLinecap="round"
            strokeDasharray={`${(v / 100) * 97.4} 97.4`} />}
        </svg>
        <div className="absolute inset-0 grid place-items-center font-mono text-xs font-semibold text-fg">{value === null ? "—" : `${Math.round(value)}%`}</div>
      </div>
      <div className="min-w-0">
        <div className="text-xs font-medium text-fg">{label}</div>
        {sub !== undefined ? <div className="text-2xs text-muted">{sub}</div> : null}
      </div>
    </div>
  );
}

/** Live countdown to an ISO time (re-renders every 30 s). */
export function Countdown({ to }: { to: string | null }): React.ReactElement {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(id);
  }, []);
  if (to === null) return <span>—</span>;
  const ms = Date.parse(to) - now;
  if (!Number.isFinite(ms)) return <span>—</span>;
  if (ms <= 0) return <span>resetting</span>;
  const d = Math.floor(ms / 86_400_000);
  const h = Math.floor((ms % 86_400_000) / 3_600_000);
  const m = Math.floor((ms % 3_600_000) / 60_000);
  return <span>{d > 0 ? `${d}d ${h}h` : h > 0 ? `${h}h ${m}m` : `${m}m`}</span>;
}
