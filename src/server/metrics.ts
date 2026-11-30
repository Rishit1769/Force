/**
 * Historical metrics for the dashboard, computed from existing records
 * (Hermes sessions, orchestrator run events, plans, Git, registry) plus the
 * local telemetry collector (system, quota snapshots, lanes). Read-only.
 *
 * Token semantics (no double counting):
 *  - Hermes: input excludes cache reads (Hermes normalises it so); reasoning ⊆ output.
 *  - Codex:  cached_input_tokens ⊆ input_tokens; reasoning_output_tokens ⊆ output_tokens.
 *  - Claude: input_tokens excludes cache_read/cache_creation.
 *  total = freshInput + cachedInput + cacheWrite + output. Reasoning is reported "of output".
 * Session/run totals are attributed to the session/run start (Hermes keeps totals per
 * session, not per call); interval charts say so.
 */
import { execFileSync } from "node:child_process";
import { existsSync, statSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { orchestratorTrace, type ActivityKind } from "../core/activity.ts";
import { tail, tailLines } from "../core/collectors/logs.ts";
import { readPlan } from "../core/plan.ts";
import type { Project, Registry, Run } from "../core/registry.ts";
import { readSpec } from "../core/spec.ts";
import { openTelemetry, querySeries, type SeriesPoint } from "../core/telemetry.ts";

export const RANGES: Record<string, number | null> = {
  "15m": 15 * 60_000, "1h": 3600_000, "6h": 6 * 3600_000, "24h": 24 * 3600_000, "7d": 7 * 24 * 3600_000, all: null,
};

export interface Window { range: string; from: number; to: number; bucketMs: number }

const NICE_BUCKETS = [60_000, 2 * 60_000, 5 * 60_000, 10 * 60_000, 15 * 60_000, 30 * 60_000, 3600_000, 3 * 3600_000, 6 * 3600_000, 12 * 3600_000, 24 * 3600_000, 7 * 24 * 3600_000];

export function windowOf(range: string | null, earliest: number | null, now = Date.now()): Window {
  const key = range !== null && range in RANGES ? range : "24h";
  const span = RANGES[key];
  const from = span === null ? Math.min(earliest ?? now - 7 * 24 * 3600_000, now - 3600_000) : now - span;
  const target = (now - from) / 48;
  const bucketMs = NICE_BUCKETS.find((b) => b >= target) ?? NICE_BUCKETS[NICE_BUCKETS.length - 1];
  return { range: key, from: Math.floor(from / bucketMs) * bucketMs, to: now, bucketMs };
}

// ---------------------------------------------------------------- token records

export interface TokenSet { freshInput: number; cachedInput: number; cacheWrite?: number; output: number; reasoning: number }
export interface UsageRecord {
  id: string;
  kind: "worker" | "orchestrator";
  source: "opencode-go" | "codex" | "claude";
  projectId: string | null;
  projectName: string | null;
  model: string | null;
  provider: string | null;
  start: number;
  end: number | null;
  tokens: TokenSet;
  modelCalls: number | null;
  toolCalls: number | null;
  label: string;
  /** false when the source has not reported usage (e.g. a Codex turn still in progress). */
  reported: boolean;
}

const total = (t: TokenSet): number => t.freshInput + t.cachedInput + (t.cacheWrite ?? 0) + t.output;
const num = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) ? v : 0);

function ownerOf(projects: Project[], cwd: string | null): Project | undefined {
  if (cwd === null) return undefined;
  return projects.filter((p) => cwd === p.path || cwd.startsWith(p.path + "/")).sort((a, b) => b.path.length - a.path.length)[0];
}

/** Hermes sessions whose cwd is inside a registered repo. */
export function workerRecords(hermesHome: string, projects: Project[]): UsageRecord[] {
  const file = join(hermesHome, "state.db");
  if (!existsSync(file) || projects.length === 0) return [];
  let db: DatabaseSync | null = null;
  try {
    db = new DatabaseSync(file, { readOnly: true });
    const columns = db.prepare("PRAGMA table_info(sessions)").all() as { name: string }[];
    const writes = columns.some(column => column.name === "cache_write_tokens") ? "cache_write_tokens" : "NULL AS cache_write_tokens";
    const rows = db.prepare(
      `SELECT id, started_at, ended_at, model, cwd, input_tokens, output_tokens, cache_read_tokens, ${writes}, reasoning_tokens,
              api_call_count, tool_call_count, json_extract(model_config, '$.gateway_runtime.provider') AS provider
       FROM sessions WHERE cwd IS NOT NULL`,
    ).all() as Record<string, unknown>[];
    const records: UsageRecord[] = [];
    for (const row of rows) {
      const owner = ownerOf(projects, typeof row.cwd === "string" ? row.cwd : null);
      if (owner === undefined) continue;
      const start = num(row.started_at) * 1000;
      if (start <= 0) continue;
      records.push({
        id: String(row.id), kind: "worker", source: "opencode-go",
        projectId: owner.id, projectName: owner.name,
        model: typeof row.model === "string" ? row.model : null,
        provider: typeof row.provider === "string" ? row.provider : null,
        start, end: row.ended_at === null ? null : num(row.ended_at) * 1000,
        tokens: { freshInput: num(row.input_tokens), cachedInput: num(row.cache_read_tokens), cacheWrite: typeof row.cache_write_tokens === "number" ? row.cache_write_tokens : undefined, output: num(row.output_tokens), reasoning: num(row.reasoning_tokens) },
        modelCalls: typeof row.api_call_count === "number" ? row.api_call_count : null,
        toolCalls: typeof row.tool_call_count === "number" ? row.tool_call_count : null,
        label: String(row.id),
        reported: [row.input_tokens, row.cache_read_tokens, row.cache_write_tokens, row.output_tokens].some(value => typeof value === "number" && value > 0),
      });
    }
    return records;
  } catch {
    return [];
  } finally {
    try { db?.close(); } catch { /* ignore */ }
  }
}

interface RunUsage { tokens: TokenSet; turns: number; kinds: Record<string, number> }
const runCache = new Map<string, { mtime: number; usage: RunUsage }>();

/** Orchestrator usage and activity mix from one run's events (cached by mtime). */
export function runUsage(run: Run, repo: string | null): RunUsage | null {
  if (run.eventsPath === null || !existsSync(run.eventsPath)) return null;
  let mtime = 0;
  try { mtime = statSync(run.eventsPath).mtimeMs; } catch { return null; }
  const hit = runCache.get(run.id);
  if (hit !== undefined && hit.mtime === mtime) return hit.usage;
  const lines = tailLines(run.eventsPath, 8 * 1024 * 1024);
  const tokens: TokenSet = { freshInput: 0, cachedInput: 0, output: 0, reasoning: 0 };
  let turns = 0;
  let lastClaude: TokenSet | null = null;
  for (const line of lines) {
    if (!line.includes('"usage"')) continue;
    let event: Record<string, unknown>;
    try { event = JSON.parse(line) as Record<string, unknown>; } catch { continue; }
    const usage = event.usage as Record<string, unknown> | undefined;
    if (usage === undefined || usage === null) continue;
    if (event.type === "turn.completed") {
      const input = num(usage.input_tokens);
      const cached = Math.min(num(usage.cached_input_tokens), input);
      tokens.freshInput += input - cached;
      tokens.cachedInput += cached;
      tokens.output += num(usage.output_tokens);
      tokens.reasoning += num(usage.reasoning_output_tokens);
      turns += 1;
    } else if (event.type === "result") {
      // Claude's result usage is the session total for that invocation.
      lastClaude = {
        freshInput: num(usage.input_tokens),
        cacheWrite: typeof usage.cache_creation_input_tokens === "number" ? usage.cache_creation_input_tokens : undefined,
        cachedInput: num(usage.cache_read_input_tokens), output: num(usage.output_tokens), reasoning: 0,
      };
      turns += num(event.num_turns);
    }
  }
  if (lastClaude !== null) Object.assign(tokens, lastClaude);
  const kinds: Record<string, number> = {};
  for (const action of orchestratorTrace(lines, repo).actions) kinds[action.kind] = (kinds[action.kind] ?? 0) + 1;
  const usage = { tokens, turns, kinds };
  runCache.set(run.id, { mtime, usage });
  return usage;
}

export function orchestratorRecords(reg: Registry, projects: Project[]): UsageRecord[] {
  const out: UsageRecord[] = [];
  for (const project of projects) {
    for (const run of reg.listRuns(project.id, 200)) {
      const usage = runUsage(run, project.path);
      out.push({
        id: run.id, kind: "orchestrator", source: run.orchestrator === "claude" ? "claude" : "codex",
        projectId: project.id, projectName: project.name, model: run.model,
        provider: run.orchestrator === "claude" ? "anthropic" : "openai",
        start: Date.parse(run.startedAt), end: run.endedAt === null ? null : Date.parse(run.endedAt),
        tokens: usage?.tokens ?? { freshInput: 0, cachedInput: 0, output: 0, reasoning: 0 },
        modelCalls: usage === null || usage.turns === 0 ? null : usage.turns, toolCalls: null,
        label: `${run.orchestrator} ${run.id}`,
        reported: usage !== null && usage.turns > 0,
      });
    }
  }
  return out;
}

// ---------------------------------------------------------------- usage analytics

function addTo(target: Record<string, number>, t: TokenSet, calls: number | null, tools: number | null): void {
  target.freshInput = (target.freshInput ?? 0) + t.freshInput;
  target.cachedInput = (target.cachedInput ?? 0) + t.cachedInput;
  if (t.cacheWrite !== undefined) target.cacheWrite = (target.cacheWrite ?? 0) + t.cacheWrite;
  target.output = (target.output ?? 0) + t.output;
  target.reasoning = (target.reasoning ?? 0) + t.reasoning;
  target.total = (target.total ?? 0) + total(t);
  if (calls !== null) target.modelCalls = (target.modelCalls ?? 0) + calls;
  if (tools !== null) target.toolCalls = (target.toolCalls ?? 0) + tools;
  target.sessions = (target.sessions ?? 0) + 1;
}

export function usageMetrics(records: UsageRecord[], win: Window) {
  const all = records.filter((r) => r.start >= win.from && r.start <= win.to);
  const unreported = all.filter((r) => !r.reported).map((r) => ({ id: r.id, kind: r.kind, source: r.source, project: r.projectName }));
  const inRange = all.filter((r) => r.reported);
  const series = new Map<number, Record<string, number>>();
  for (let t = win.from; t <= win.to; t += win.bucketMs) series.set(t, { t });
  const group = (key: (r: UsageRecord) => string | null) => {
    const map = new Map<string, Record<string, number>>();
    for (const r of inRange) {
      const k = key(r) ?? "unknown";
      const row = map.get(k) ?? {};
      addTo(row, r.tokens, r.modelCalls, r.toolCalls);
      map.set(k, row);
    }
    return [...map.entries()].map(([name, v]) => ({ name, ...v } as { name: string } & Record<string, number>)).sort((a, b) => (b.total ?? 0) - (a.total ?? 0));
  };
  for (const r of inRange) {
    const bucket = Math.floor((r.start - win.from) / win.bucketMs) * win.bucketMs + win.from;
    const row = series.get(bucket);
    if (row === undefined) continue;
    addTo(row, r.tokens, r.modelCalls, r.toolCalls);
    row[`src_${r.source}`] = (row[`src_${r.source}`] ?? 0) + total(r.tokens);
  }
  const bySource = group((r) => r.source);
  const cache = bySource.map((s) => ({
    name: s.name,
    // cached share of all prompt tokens (fresh + cached); valid for all three sources as normalised above
    ratio: (s.freshInput ?? 0) + (s.cachedInput ?? 0) > 0 ? (s.cachedInput ?? 0) / ((s.freshInput ?? 0) + (s.cachedInput ?? 0) + (s.cacheWrite ?? 0)) : null,
  }));
  return {
    window: win,
    totals: (() => { const t: Record<string, number> = {}; for (const r of inRange) addTo(t, r.tokens, r.modelCalls, r.toolCalls); return t; })(),
    series: [...series.values()],
    bySource,
    byProject: group((r) => r.projectName),
    byModel: group((r) => r.model),
    byProvider: group((r) => r.provider),
    byKind: group((r) => r.kind),
    cache,
    unreported,
    sessions: inRange.sort((a, b) => b.start - a.start).slice(0, 300).map((r) => ({
      id: r.id, kind: r.kind, source: r.source, project: r.projectName, projectId: r.projectId, model: r.model, provider: r.provider,
      start: new Date(r.start).toISOString(), end: r.end === null ? null : new Date(r.end).toISOString(),
      ...r.tokens, total: total(r.tokens), modelCalls: r.modelCalls, toolCalls: r.toolCalls, label: r.label,
    })),
  };
}

/**
 * Peak number of workers / orchestrators running at the same instant within each
 * bucket (sweep line over session/run intervals; open intervals end at `now`).
 */
export function concurrency(records: UsageRecord[], win: Window, now = Date.now()) {
  const peak = (kind: UsageRecord["kind"]): number[] => {
    const events: [number, number][] = [];
    for (const r of records) {
      if (r.kind !== kind) continue;
      // an open interval is running at `now`, so it counts in the bucket containing `now`
      const end = r.end ?? now + 1;
      if (end <= win.from || r.start > win.to) continue;
      events.push([r.start, 1], [end, -1]);
    }
    events.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    const buckets = Math.floor((win.to - win.from) / win.bucketMs) + 1;
    const out = new Array<number>(buckets).fill(0);
    let level = 0;
    let i = 0;
    for (let b = 0; b < buckets; b++) {
      const start = win.from + b * win.bucketMs;
      const end = start + win.bucketMs;
      while (i < events.length && events[i][0] <= start) level += events[i++][1];
      let max = level;
      while (i < events.length && events[i][0] < end) { level += events[i++][1]; max = Math.max(max, level); }
      out[b] = Math.max(0, max);
    }
    return out;
  };
  const workers = peak("worker");
  const orchestrators = peak("orchestrator");
  return workers.map((w, b) => ({ t: win.from + b * win.bucketMs, workers: w, orchestrators: orchestrators[b] }));
}

// ---------------------------------------------------------------- telemetry-backed

export function telemetrySeries(file: string, win: Window) {
  if (!existsSync(file)) return { available: false as const, reason: "telemetry collector has not written any samples yet" };
  const db = openTelemetry(file, true);
  try {
    const get = (kind: string, agg: "avg" | "max" = "avg"): SeriesPoint[] => querySeries(db, kind, win.from, win.to, win.bucketMs, agg);
    const started = db.prepare("SELECT value FROM meta WHERE key = 'collector_started_at'").get() as { value?: string } | undefined;
    const quota = db.prepare("SELECT ts, label, used_percent AS usedPercent, resets_at AS resetsAt FROM quota WHERE ts >= ? ORDER BY ts").all(win.from) as { ts: number; label: string; usedPercent: number; resetsAt: string | null }[];
    const lanes = db.prepare("SELECT ts, lane, session, prev_session AS prevSession, context, tasks, reason FROM lane_events WHERE ts >= ? ORDER BY ts DESC LIMIT 200").all(win.from);
    const latest = db.prepare("SELECT MAX(ts) AS ts FROM samples").get() as { ts?: number } | undefined;
    const quotaSeries = new Map<number, Record<string, number>>();
    for (const q of quota) {
      const row = quotaSeries.get(q.ts) ?? { t: q.ts };
      row[q.label] = q.usedPercent;
      quotaSeries.set(q.ts, row);
    }
    return {
      available: true as const,
      collectorStartedAt: started?.value === undefined ? null : Number(started.value),
      lastSampleAt: latest?.ts ?? null,
      cpu: get("sys.cpu"),
      memUsed: get("sys.mem_used"),
      memTotal: get("sys.mem_total", "max"),
      diskUsed: get("sys.disk_used"),
      diskTotal: get("sys.disk_total", "max"),
      procCpu: get("proc.cpu"),
      procRss: get("proc.rss"),
      laneContext: get("lane.context", "max"),
      quota: [...quotaSeries.values()],
      quotaLatest: quota.length === 0 ? [] : quota.filter((q) => q.ts === quota[quota.length - 1].ts),
      laneEvents: lanes,
    };
  } finally {
    db.close();
  }
}

// ---------------------------------------------------------------- git, tests, blockers, logs, plans

const gitCache = new Map<string, { head: string; commits: GitCommitStat[] }>();
export interface GitCommitStat { hash: string; date: string; subject: string; additions: number; deletions: number; files: number; project: string; projectId: string; verified: boolean }

export function gitStats(projects: Project[], verifiedCommits: Map<string, Set<string>>): GitCommitStat[] {
  const out: GitCommitStat[] = [];
  for (const project of projects) {
    let head = "";
    try { head = execFileSync("git", ["-C", project.path, "rev-parse", "HEAD"], { encoding: "utf8", timeout: 3000, stdio: ["ignore", "pipe", "ignore"] }).trim(); } catch { continue; }
    let commits = gitCache.get(project.id)?.head === head ? gitCache.get(project.id)?.commits : undefined;
    if (commits === undefined) {
      commits = [];
      try {
        const raw = execFileSync("git", ["-C", project.path, "-c", "core.fsmonitor=false", "log", "-n", "500", "--numstat", "--format=%x1e%H%x09%cI%x09%s"],
          { encoding: "utf8", timeout: 10_000, maxBuffer: 32 * 1024 * 1024, stdio: ["ignore", "pipe", "ignore"] });
        for (const chunk of raw.split("\x1e")) {
          if (chunk.trim() === "") continue;
          const [headLine, ...stats] = chunk.split("\n");
          const [hash, date, subject] = headLine.split("\t");
          let additions = 0; let deletions = 0; let files = 0;
          for (const s of stats) {
            const m = /^(\d+|-)\t(\d+|-)\t/.exec(s);
            if (m === null) continue;
            files += 1;
            additions += m[1] === "-" ? 0 : Number(m[1]);
            deletions += m[2] === "-" ? 0 : Number(m[2]);
          }
          commits.push({ hash, date, subject: subject ?? "", additions, deletions, files, project: project.name, projectId: project.id, verified: false });
        }
      } catch { /* not a repo or empty */ }
      gitCache.set(project.id, { head, commits });
    }
    const verified = verifiedCommits.get(project.id) ?? new Set<string>();
    for (const c of commits) out.push({ ...c, verified: [...verified].some((v) => c.hash.startsWith(v) || v.startsWith(c.hash)) });
  }
  return out.sort((a, b) => Date.parse(b.date) - Date.parse(a.date));
}

export interface PlanSummary {
  projectId: string; project: string;
  phases: { id: string; description: string; state: string; dependsOn: string[]; tasks: { id: string; description: string; state: string; commits: string[]; requirementIds: string[]; components: string[] }[]; firstCommit: string | null; lastCommit: string | null }[];
  requirements: number; requirementsCovered: number; tasks: number; tasksVerified: number;
}

export function planSummaries(forceHome: string, projects: Project[], commitDates: Map<string, string>): PlanSummary[] {
  const out: PlanSummary[] = [];
  for (const project of projects) {
    let spec = null;
    try { spec = readSpec(project.path); } catch { spec = null; }
    if (spec === null) continue;
    const stored = readPlan(forceHome, project.id, spec);
    if (stored.state !== "valid") continue;
    const plan = stored.plan;
    const verifiedReq = new Set(plan.phases.flatMap((p) => p.tasks.filter((t) => t.state === "verified").flatMap((t) => t.requirementIds)));
    out.push({
      projectId: project.id, project: project.name,
      phases: plan.phases.map((phase) => {
        const dates = phase.tasks.flatMap((t) => t.commits).map((c) => [...commitDates.entries()].find(([h]) => h.startsWith(c) || c.startsWith(h))?.[1]).filter((d): d is string => d !== undefined).sort();
        return {
          id: phase.id, description: phase.description, state: phase.state, dependsOn: phase.dependsOn ?? [],
          tasks: phase.tasks.map((t) => ({ id: t.id, description: t.description, state: t.state, commits: t.commits, requirementIds: t.requirementIds, components: t.components })),
          firstCommit: dates[0] ?? null, lastCommit: dates[dates.length - 1] ?? null,
        };
      }),
      requirements: plan.requirements.length,
      requirementsCovered: plan.requirements.filter((r) => verifiedReq.has(r.id)).length,
      tasks: plan.phases.reduce((n, p) => n + p.tasks.length, 0),
      tasksVerified: plan.phases.reduce((n, p) => n + p.tasks.filter((t) => t.state === "verified").length, 0),
    });
  }
  return out;
}

export function verificationRows(reg: Registry, projectId: string | null) {
  const rows = reg.prepare(
    `SELECT v.project_id AS projectId, p.name AS project, v.run_id AS runId, v.command, v.exit_code AS exitCode, v.passed, v.summary, v.at
     FROM verifications v LEFT JOIN projects p ON p.id = v.project_id ${projectId === null ? "" : "WHERE v.project_id = ?"} ORDER BY v.at`,
  ).all(...(projectId === null ? [] : [projectId])) as { projectId: string; project: string | null; runId: string | null; command: string; exitCode: number | null; passed: number; summary: string | null; at: string }[];
  return rows.map((r) => {
    const counts = /(\d+)\s+passed/.exec(r.summary ?? "");
    return { ...r, passed: r.passed === 1, testsPassed: counts === null ? null : Number(counts[1]) };
  });
}

const BLOCKER_CATEGORIES: [string, RegExp][] = [
  ["specification", /spec|approval|approved/i],
  ["verification", /verif|check|test/i],
  ["permission", /permission|denied|sandbox/i],
  ["plan", /plan|ambigu|blocker/i],
  ["git", /git|commit|HEAD/i],
  ["retired isolation", /docker|isolation|gateway|symlink|security:|canary|proxy/i],
  ["exit code", /exit \d+/i],
  ["interrupted", /interrupt/i],
];

export function blockerMetrics(reg: Registry, projectId: string | null) {
  const where = projectId === null ? "" : "WHERE t.project_id = ?";
  const transitions = reg.prepare(
    `SELECT t.project_id AS projectId, p.name AS project, t.from_state AS fromState, t.to_state AS toState, t.reason, t.at
     FROM transitions t LEFT JOIN projects p ON p.id = t.project_id ${where} ORDER BY t.at`,
  ).all(...(projectId === null ? [] : [projectId])) as { projectId: string; project: string | null; fromState: string | null; toState: string; reason: string | null; at: string }[];
  const bad = new Set(["blocked", "failed", "interrupted"]);
  const incidents: { project: string | null; projectId: string; state: string; reason: string | null; category: string; at: string; recoveredAt: string | null; recoveryMs: number | null }[] = [];
  for (let i = 0; i < transitions.length; i++) {
    const t = transitions[i];
    if (!bad.has(t.toState)) continue;
    const next = transitions.slice(i + 1).find((n) => n.projectId === t.projectId && (n.toState === "running" || n.toState === "completed" || n.toState === "ready"));
    const category = t.toState === "interrupted" ? "interrupted" : (BLOCKER_CATEGORIES.find(([, re]) => re.test(t.reason ?? ""))?.[0] ?? "other");
    incidents.push({
      project: t.project, projectId: t.projectId, state: t.toState, reason: t.reason, category, at: t.at,
      recoveredAt: next?.at ?? null, recoveryMs: next === undefined ? null : Date.parse(next.at) - Date.parse(t.at),
    });
  }
  const recoveries = reg.prepare(
    `SELECT r.project_id AS projectId, p.name AS project, r.at, r.report_json AS report FROM recoveries r LEFT JOIN projects p ON p.id = r.project_id
     ${projectId === null ? "" : "WHERE r.project_id = ?"} ORDER BY r.at DESC LIMIT 50`,
  ).all(...(projectId === null ? [] : [projectId])) as { projectId: string; project: string | null; at: string; report: string }[];
  return {
    incidents: incidents.reverse(),
    recoveries: recoveries.map((r) => {
      let summary: Record<string, unknown> = {};
      try {
        const parsed = JSON.parse(r.report) as Record<string, unknown>;
        summary = {
          orphanedWorkers: Array.isArray(parsed.orphanedWorkers) ? parsed.orphanedWorkers.length : null,
          activeWorkers: Array.isArray(parsed.activeWorkers) ? parsed.activeWorkers.length : null,
          specHashOk: parsed.specHashOk ?? null,
        };
      } catch { /* keep empty */ }
      return { projectId: r.projectId, project: r.project, at: r.at, ...summary };
    }),
  };
}

export interface LogEntry { t: number | null; level: string; source: string; logger: string; message: string }
const LOG_LINE = /^(\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2})(?:[,.](\d+))?\s+(DEBUG|INFO|WARNING|WARN|ERROR|CRITICAL)\s+(?:\[[^\]]*\]\s+)?([\w.:-]+):\s?(.*)$/;

export function hermesLogEntries(hermesHome: string, redact: (s: string) => string, maxBytes = 2 * 1024 * 1024): LogEntry[] {
  const out: LogEntry[] = [];
  for (const [source, file] of [["agent", "agent.log"], ["errors", "errors.log"]] as const) {
    const text = tail(join(hermesHome, "logs", file), maxBytes);
    if (text === null) continue;
    for (const line of text.split("\n")) {
      const m = LOG_LINE.exec(line);
      if (m === null) continue;
      const t = Date.parse(m[1].replace(" ", "T"));
      out.push({ t: Number.isFinite(t) ? t + Number((m[2] ?? "0").slice(0, 3).padEnd(3, "0")) : null, level: m[3] === "WARN" ? "WARNING" : m[3], source, logger: m[4], message: redact(m[5].slice(0, 600)) });
    }
  }
  return out.sort((a, b) => (a.t ?? 0) - (b.t ?? 0));
}

export function activityKinds(reg: Registry, projects: Project[]) {
  const rows: { run: string; project: string; orchestrator: string; model: string | null; start: string; end: string | null; endState: string | null; durationMs: number | null; kinds: Partial<Record<ActivityKind, number>>; tokens: TokenSet | null; turns: number | null }[] = [];
  for (const project of projects) {
    for (const run of reg.listRuns(project.id, 50)) {
      const usage = runUsage(run, project.path);
      rows.push({
        run: run.id, project: project.name, orchestrator: run.orchestrator, model: run.model,
        start: run.startedAt, end: run.endedAt, endState: run.endState,
        durationMs: run.endedAt === null ? null : Date.parse(run.endedAt) - Date.parse(run.startedAt),
        kinds: usage?.kinds ?? {}, tokens: usage?.tokens ?? null, turns: usage?.turns ?? null,
      });
    }
  }
  return rows.sort((a, b) => b.start.localeCompare(a.start));
}
