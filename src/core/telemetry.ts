/**
 * Lightweight local telemetry for metrics that no existing record keeps:
 * host CPU/memory/disk, per-agent-process CPU/RSS, OpenCode Go quota snapshots
 * and persistent-lane context sizes / rotations.
 *
 * - Runs inside the dashboard server only; the autonomous runtime never depends on it.
 * - Own SQLite file (~/.force/telemetry.db), WAL, one batched transaction per sample.
 * - Raw samples kept 48 h, hourly rollups (avg/max) kept 30 days; pruned hourly.
 * - Nothing is back-filled: series start when the collector starts.
 */
import { execFile } from "node:child_process";
import { readdirSync, readFileSync, statfsSync } from "node:fs";
import { cpus, freemem, homedir, totalmem } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

export const RAW_RETENTION_MS = 48 * 3600_000;
export const ROLLUP_RETENTION_MS = 30 * 24 * 3600_000;
export const SAMPLE_MS = 30_000;
export const QUOTA_MS = 5 * 60_000;

export interface Sample { ts: number; kind: string; key: string; value: number }
export interface QuotaSnapshot { ts: number; label: string; usedPercent: number; resetsAt: string | null }
export interface LaneEvent { ts: number; lane: string; session: string | null; prevSession: string | null; context: number | null; tasks: number | null; reason: string }

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS samples (ts INTEGER NOT NULL, kind TEXT NOT NULL, key TEXT NOT NULL, value REAL NOT NULL);
  CREATE INDEX IF NOT EXISTS samples_kind_ts ON samples(kind, ts);
  CREATE TABLE IF NOT EXISTS rollups (hour INTEGER NOT NULL, kind TEXT NOT NULL, key TEXT NOT NULL, avg REAL NOT NULL, max REAL NOT NULL, n INTEGER NOT NULL,
    PRIMARY KEY (hour, kind, key));
  CREATE INDEX IF NOT EXISTS rollups_kind_hour ON rollups(kind, hour);
  CREATE TABLE IF NOT EXISTS quota (ts INTEGER NOT NULL, label TEXT NOT NULL, used_percent REAL NOT NULL, resets_at TEXT, PRIMARY KEY (ts, label));
  CREATE TABLE IF NOT EXISTS lane_events (ts INTEGER NOT NULL, lane TEXT NOT NULL, session TEXT, prev_session TEXT, context INTEGER, tasks INTEGER, reason TEXT NOT NULL);
  CREATE INDEX IF NOT EXISTS lane_events_ts ON lane_events(ts);
  CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
`;

export function openTelemetry(file: string, readOnly = false): DatabaseSync {
  const db = new DatabaseSync(file, readOnly ? { readOnly: true } : {});
  if (!readOnly) {
    db.exec("PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL;");
    db.exec(SCHEMA);
  }
  return db;
}

export function writeSamples(db: DatabaseSync, samples: Sample[]): void {
  if (samples.length === 0) return;
  const insert = db.prepare("INSERT INTO samples (ts, kind, key, value) VALUES (?, ?, ?, ?)");
  db.exec("BEGIN");
  try {
    for (const s of samples) insert.run(s.ts, s.kind, s.key, s.value);
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

/** Roll completed hours into `rollups`, then drop expired raw rows and rollups. */
export function compact(db: DatabaseSync, nowMs: number): void {
  const currentHour = Math.floor(nowMs / 3600_000) * 3600_000;
  db.exec("BEGIN");
  try {
    db.prepare(
      `INSERT OR REPLACE INTO rollups (hour, kind, key, avg, max, n)
       SELECT (ts / 3600000) * 3600000 AS hour, kind, key, AVG(value), MAX(value), COUNT(*)
       FROM samples WHERE ts < ? AND ts >= ? GROUP BY hour, kind, key`,
    ).run(currentHour, currentHour - 3 * 3600_000);
    db.prepare("DELETE FROM samples WHERE ts < ?").run(nowMs - RAW_RETENTION_MS);
    db.prepare("DELETE FROM rollups WHERE hour < ?").run(nowMs - ROLLUP_RETENTION_MS);
    db.prepare("DELETE FROM quota WHERE ts < ?").run(nowMs - ROLLUP_RETENTION_MS);
    db.prepare("DELETE FROM lane_events WHERE ts < ?").run(nowMs - ROLLUP_RETENTION_MS);
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

// ---------------------------------------------------------------- probes

let lastCpu: { idle: number; total: number } | null = null;
function cpuPercent(): number | null {
  let idle = 0;
  let total = 0;
  for (const cpu of cpus()) {
    const t = cpu.times;
    idle += t.idle;
    total += t.user + t.nice + t.sys + t.idle + t.irq;
  }
  const prev = lastCpu;
  lastCpu = { idle, total };
  if (prev === null || total <= prev.total) return null;
  return Math.max(0, Math.min(100, (1 - (idle - prev.idle) / (total - prev.total)) * 100));
}

/** Process groups the dashboard shows. Order matters: first match wins. */
export const PROCESS_GROUPS: [string, RegExp][] = [
  ["worker", /plan-tools\/runtime\/worker\.[jt]s|\/bin\/ds\b|\bds -\s*$/],
  ["hermes", /\bhermes(?:-agent)?\b/],
  ["codex", /\bcodex\b/],
  ["claude", /(?:^|\/)claude(?:\s|$)|claude-code|@anthropic-ai\/claude/],
  ["force", /\bforce (?:claude|codex|dashboard|init|status)\b|\/force\/bin\/force/],
];

export function groupOf(command: string): string | null {
  for (const [name, re] of PROCESS_GROUPS) if (re.test(command)) return name;
  return null;
}

export interface ProcessRow { pid: number; cpu: number; rssKb: number; command: string; group: string }

export function parsePs(out: string): ProcessRow[] {
  const rows: ProcessRow[] = [];
  for (const line of out.split("\n")) {
    const m = /^\s*(\d+)\s+([\d.]+)\s+(\d+)\s+(.*)$/.exec(line);
    if (m === null) continue;
    const group = groupOf(m[4]);
    if (group === null) continue;
    rows.push({ pid: Number(m[1]), cpu: Number(m[2]), rssKb: Number(m[3]), command: m[4], group });
  }
  return rows;
}

function ps(): Promise<ProcessRow[]> {
  return new Promise((resolve) => {
    execFile("ps", ["-axo", "pid=,pcpu=,rss=,command="], { timeout: 5000, maxBuffer: 8 * 1024 * 1024 }, (error, stdout) => {
      resolve(error === null ? parsePs(stdout) : []);
    });
  });
}

function quota(bin: string): Promise<QuotaSnapshot[]> {
  return new Promise((resolve) => {
    execFile(bin, ["usage", "--provider", "opencode-go", "--json"], { timeout: 20_000 }, (error, stdout) => {
      if (error !== null) return resolve([]);
      try {
        const report = JSON.parse(stdout) as { windows?: { label?: string; used_percent?: number; resets_at?: string | null }[] };
        const ts = Date.now();
        resolve((report.windows ?? []).flatMap((w) =>
          typeof w.used_percent === "number" && typeof w.label === "string"
            ? [{ ts, label: w.label, usedPercent: w.used_percent, resetsAt: w.resets_at ?? null }] : []));
      } catch {
        resolve([]);
      }
    });
  });
}

interface LaneState { session: string | null; tasks: number | null }
function readLanes(dir: string): Map<string, LaneState> {
  const lanes = new Map<string, LaneState>();
  let names: string[] = [];
  try { names = readdirSync(dir); } catch { return lanes; }
  for (const name of names) {
    if (!name.endsWith(".env")) continue;
    try {
      const text = readFileSync(join(dir, name), "utf8");
      const get = (key: string): string | null => {
        const m = new RegExp(`^${key}=(.*)$`, "m").exec(text);
        return m === null ? null : m[1].replace(/^'(.*)'$/, "$1").replace(/^"(.*)"$/, "$1");
      };
      const tasks = Number(get("TASKS"));
      lanes.set(name.replace(/\.env$/, ""), { session: get("SESSION") || null, tasks: Number.isFinite(tasks) ? tasks : null });
    } catch { /* unreadable lane file: skip */ }
  }
  return lanes;
}

function contextOf(hermesDb: string, session: string): number | null {
  let db: DatabaseSync | null = null;
  try {
    db = new DatabaseSync(hermesDb, { readOnly: true });
    const row = db.prepare("SELECT json_extract(model_config, '$._usage_anchor.prompt_tokens') AS ctx FROM sessions WHERE id = ?").get(session) as { ctx?: unknown } | undefined;
    return typeof row?.ctx === "number" ? row.ctx : null;
  } catch {
    return null;
  } finally {
    try { db?.close(); } catch { /* ignore */ }
  }
}

// ---------------------------------------------------------------- collector

export interface CollectorOptions {
  file: string;
  hermesBin?: string | null;
  hermesHome?: string;
  lanesDir?: string;
  diskPath?: string;
  sampleMs?: number;
}

export interface Collector { stop(): void; lastSampleAt(): number | null }

export function startCollector(options: CollectorOptions): Collector {
  const db = openTelemetry(options.file);
  const lanesDir = options.lanesDir ?? join(homedir(), ".local", "state", "ds", "lanes");
  const hermesDb = join(options.hermesHome ?? join(homedir(), ".hermes"), "state.db");
  db.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES ('collector_started_at', ?)").run(String(Date.now()));
  let previousLanes: Map<string, LaneState> | null = null;
  let lastQuota = 0;
  let lastCompact = 0;
  let last: number | null = null;
  let running = false;

  const tick = async (): Promise<void> => {
    if (running) return;
    running = true;
    try {
      const ts = Date.now();
      const samples: Sample[] = [];
      const cpu = cpuPercent();
      if (cpu !== null) samples.push({ ts, kind: "sys.cpu", key: "host", value: cpu });
      samples.push({ ts, kind: "sys.mem_used", key: "host", value: totalmem() - freemem() });
      samples.push({ ts, kind: "sys.mem_total", key: "host", value: totalmem() });
      try {
        const fs = statfsSync(options.diskPath ?? homedir());
        samples.push({ ts, kind: "sys.disk_used", key: "home", value: (fs.blocks - fs.bfree) * fs.bsize });
        samples.push({ ts, kind: "sys.disk_total", key: "home", value: fs.blocks * fs.bsize });
      } catch { /* statfs unsupported */ }
      const procs = await ps();
      const byGroup = new Map<string, { cpu: number; rss: number; n: number }>();
      for (const row of procs) {
        const g = byGroup.get(row.group) ?? { cpu: 0, rss: 0, n: 0 };
        g.cpu += row.cpu; g.rss += row.rssKb * 1024; g.n += 1;
        byGroup.set(row.group, g);
      }
      for (const [group, g] of byGroup) {
        samples.push({ ts, kind: "proc.cpu", key: group, value: g.cpu });
        samples.push({ ts, kind: "proc.rss", key: group, value: g.rss });
        samples.push({ ts, kind: "proc.count", key: group, value: g.n });
      }
      const lanes = readLanes(lanesDir);
      for (const [lane, state] of lanes) {
        const ctx = state.session === null ? null : contextOf(hermesDb, state.session);
        if (ctx !== null) samples.push({ ts, kind: "lane.context", key: lane, value: ctx });
        const prev = previousLanes?.get(lane);
        if (previousLanes !== null && (prev === undefined || prev.session !== state.session)) {
          db.prepare("INSERT INTO lane_events (ts, lane, session, prev_session, context, tasks, reason) VALUES (?, ?, ?, ?, ?, ?, ?)")
            .run(ts, lane, state.session, prev?.session ?? null, ctx, state.tasks, prev === undefined ? "lane created" : "session rotated");
        }
      }
      previousLanes = lanes;
      writeSamples(db, samples);
      if (options.hermesBin && ts - lastQuota >= QUOTA_MS) {
        lastQuota = ts;
        const snaps = await quota(options.hermesBin);
        const insert = db.prepare("INSERT OR IGNORE INTO quota (ts, label, used_percent, resets_at) VALUES (?, ?, ?, ?)");
        for (const q of snaps) insert.run(q.ts, q.label, q.usedPercent, q.resetsAt);
      }
      if (ts - lastCompact >= 3600_000) {
        lastCompact = ts;
        compact(db, ts);
      }
      last = ts;
    } catch (error) {
      process.stderr.write(`telemetry sample failed: ${(error as Error).message}\n`);
    } finally {
      running = false;
    }
  };
  void tick();
  const timer = setInterval(() => void tick(), options.sampleMs ?? SAMPLE_MS);
  timer.unref();
  return {
    stop(): void { clearInterval(timer); try { db.close(); } catch { /* ignore */ } },
    lastSampleAt: () => last,
  };
}

// ---------------------------------------------------------------- queries

export interface SeriesPoint { t: number; [key: string]: number }

/** Series of `kind` within [from, to], bucketed; uses raw samples ≤48 h, rollups beyond. */
/** Bound JS numbers arrive as REAL, so bucket expressions CAST to INTEGER to floor. */
export function querySeries(db: DatabaseSync, kind: string, from: number, to: number, bucketMs: number, agg: "avg" | "max" = "avg"): SeriesPoint[] {
  const useRaw = from >= Date.now() - RAW_RETENTION_MS;
  const rows = useRaw
    ? db.prepare(
      `SELECT CAST(ts / ? AS INTEGER) * ? AS t, key, ${agg === "max" ? "MAX" : "AVG"}(value) AS v FROM samples
       WHERE kind = ? AND ts >= ? AND ts <= ? GROUP BY t, key ORDER BY t`,
    ).all(bucketMs, bucketMs, kind, from, to)
    : db.prepare(
      `SELECT CAST(hour / ? AS INTEGER) * ? AS t, key, ${agg === "max" ? "MAX(max)" : "SUM(avg * n) / SUM(n)"} AS v FROM rollups
       WHERE kind = ? AND hour >= ? AND hour <= ? GROUP BY t, key
       UNION ALL
       SELECT CAST(ts / ? AS INTEGER) * ? AS t, key, ${agg === "max" ? "MAX" : "AVG"}(value) AS v FROM samples
       WHERE kind = ? AND ts > (SELECT COALESCE(MAX(hour) + 3600000, 0) FROM rollups WHERE kind = ?) AND ts <= ? GROUP BY t, key
       ORDER BY t`,
    ).all(Math.max(bucketMs, 3600_000), Math.max(bucketMs, 3600_000), kind, from, to, bucketMs, bucketMs, kind, kind, to);
  const points = new Map<number, SeriesPoint>();
  for (const row of rows as { t: number; key: string; v: number }[]) {
    const point = points.get(row.t) ?? { t: row.t };
    point[row.key] = row.v;
    points.set(row.t, point);
  }
  return [...points.values()].sort((a, b) => a.t - b.t);
}
