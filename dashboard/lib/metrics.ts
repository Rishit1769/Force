"use client";
/** Typed access to /api/metrics/<name>. Payload shapes mirror src/server/metrics.ts. */
import { useApi } from "@/lib/api";
import type { Src } from "@/lib/types";

export interface MetricWindow { range: string; from: number; to: number; bucketMs: number }

export interface TokenRow {
  freshInput?: number; cachedInput?: number; cacheWrite?: number; output?: number; reasoning?: number; total?: number;
  modelCalls?: number; toolCalls?: number; sessions?: number;
}
export type NamedTokenRow = TokenRow & { name: string };

export interface UsageSession extends TokenRow {
  id: string; kind: "worker" | "orchestrator"; source: string; project: string | null; projectId: string | null;
  model: string | null; provider: string | null; start: string; end: string | null; label: string;
  modelCalls?: number; toolCalls?: number;
}

export interface QuotaWindowSnap { ts: number; label: string; usedPercent: number; resetsAt: string | null }

export interface UsagePayload {
  window: MetricWindow;
  totals: TokenRow;
  series: (TokenRow & { t: number; [k: string]: number })[];
  bySource: NamedTokenRow[];
  byProject: NamedTokenRow[];
  byModel: NamedTokenRow[];
  byProvider: NamedTokenRow[];
  byKind: NamedTokenRow[];
  cache: { name: string; ratio: number | null }[];
  unreported: { id: string; kind: string; source: string; project: string | null }[];
  sessions: UsageSession[];
  concurrency: { t: number; workers: number; orchestrators: number }[];
  facets: { models: string[]; providers: string[] };
  quota: { series: Record<string, number>[]; latest: QuotaWindowSnap[]; collectorStartedAt: number | null } | null;
  quotaNow: Src<{ windows: { label: string; used_percent: number; resets_at: string | null }[] }> | { available: boolean; data?: unknown; reason?: string };
}

export interface SystemPayload {
  window: MetricWindow;
  telemetry: { available: false; reason: string } | {
    available: true; collectorStartedAt: number | null; lastSampleAt: number | null;
    cpu: Record<string, number>[]; memUsed: Record<string, number>[]; memTotal: Record<string, number>[];
    diskUsed: Record<string, number>[]; diskTotal: Record<string, number>[];
    procCpu: Record<string, number>[]; procRss: Record<string, number>[]; laneContext: Record<string, number>[];
  };
  processes: { pid: number; cpu: number; rssBytes: number; group: string; command: string }[];
  dashboard: { pid: number; rssBytes: number; heapUsedBytes: number; cpuUserMs: number; cpuSystemMs: number; uptimeSec: number };
  telemetryDbBytes: number;
}

export interface GitCommitStat { hash: string; date: string; subject: string; additions: number; deletions: number; files: number; project: string; projectId: string; verified: boolean }
export interface GitPayload { window: MetricWindow; commits: GitCommitStat[] }

export interface PlanTaskMetric { id: string; description: string; state: string; commits: string[]; requirementIds: string[]; components: string[] }
export interface PlanPhaseMetric { id: string; description: string; state: string; dependsOn: string[]; tasks: PlanTaskMetric[]; firstCommit: string | null; lastCommit: string | null }
export interface PlanMetric { projectId: string; project: string; phases: PlanPhaseMetric[]; requirements: number; requirementsCovered: number; tasks: number; tasksVerified: number }
export interface PlansPayload { plans: PlanMetric[] }

export interface TestRow { projectId: string; project: string | null; runId: string | null; command: string; exitCode: number | null; passed: boolean; summary: string | null; at: string; testsPassed: number | null }
export interface TestsPayload { window: MetricWindow; rows: TestRow[] }

export interface Incident { project: string | null; projectId: string; state: string; reason: string | null; category: string; at: string; recoveredAt: string | null; recoveryMs: number | null }
export interface BlockersPayload { incidents: Incident[]; recoveries: { projectId: string; project: string | null; at: string; orphanedWorkers?: number | null; activeWorkers?: number | null; specHashOk?: boolean | null }[] }

export interface LogEntry { t: number | null; level: string; source: string; logger: string; message: string }
export interface LogsPayload { window: MetricWindow; histogram: Record<string, number>[]; levels: Record<string, number>; total: number; matched: number; entries: LogEntry[] }

export interface OrchestratorRunMetric {
  run: string; project: string; orchestrator: string; model: string | null; start: string; end: string | null; endState: string | null;
  durationMs: number | null; kinds: Record<string, number>; tokens: { freshInput: number; cachedInput: number; output: number; reasoning: number } | null; turns: number | null;
}
export interface OrchestratorsPayload { window: MetricWindow; runs: OrchestratorRunMetric[] }

export interface LanesPayload {
  window: MetricWindow;
  telemetry: { laneContext: Record<string, number>[]; laneEvents: { ts: number; lane: string; session: string | null; prevSession: string | null; context: number | null; tasks: number | null; reason: string }[]; collectorStartedAt: number | null } | null;
}

export function metricPath(name: string, params: Record<string, string | null | undefined>): string {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== null && v !== undefined && v !== "" && v !== "all-projects") q.set(k, v);
  const s = q.toString();
  return `/api/metrics/${name}${s === "" ? "" : `?${s}`}`;
}

/** Metrics refresh every 30 s by default; the server caches 10 s. */
export function useMetric<T>(name: string, params: Record<string, string | null | undefined>, intervalMs = 30_000) {
  const state = useApi<Src<T>>(metricPath(name, params), intervalMs);
  const src = state.data;
  return {
    data: src !== null && src.available ? src.data : null,
    unavailable: src !== null && !src.available ? src.reason : state.error,
    loading: src === null && state.error === null,
    at: src !== null && src.available ? src.at : null,
  };
}

export const tokenTotal = (r: TokenRow): number => (r.freshInput ?? 0) + (r.cachedInput ?? 0) + (r.cacheWrite ?? 0) + (r.output ?? 0);
