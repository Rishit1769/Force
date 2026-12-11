import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { filterEnv } from "../env.ts";
import { epochIso, srcAvailable, srcMissing, type Src } from "./hermes.ts";

export interface UsageData {
  windows: unknown[];
  fetched_at: string;
}

export interface DayTokens {
  date: string;
  input: number;
  output: number;
  cacheRead: number;
  reasoning: number;
}

export interface TokenTotals {
  label: string;
  days: DayTokens[];
  total: Omit<DayTokens, "date">;
}

const CACHE_MS = 60_000;
const TIMEOUT_MS = 20_000;

let cache: { at: number; value: Src<UsageData> } | null = null;

export function resetUsageCache(): void {
  cache = null;
}

function hermesBin(options: { bin?: string }): string {
  return options.bin ?? process.env.FORCE_HERMES ?? "hermes";
}

/**
 * `hermes usage --provider opencode-go --json`, cached for 60 s in memory.
 * Windows are returned verbatim; no quota value is derived or estimated.
 */
export function usageWindows(options: { bin?: string; force?: boolean } = {}): Src<UsageData> {
  const now = Date.now();
  if (!options.force && cache !== null && now - cache.at < CACHE_MS) {
    return cache.value;
  }
  let value: Src<UsageData>;
  try {
    const stdout = execFileSync(
      hermesBin(options),
      ["usage", "--provider", "opencode-go", "--json"],
      { encoding: "utf8", timeout: TIMEOUT_MS, stdio: ["ignore", "pipe", "pipe"], env: filterEnv(process.env, "worker") },
    );
    const parsed = JSON.parse(stdout) as unknown;
    const windows =
      typeof parsed === "object" && parsed !== null && Array.isArray((parsed as { windows?: unknown }).windows)
        ? ((parsed as { windows: unknown[] }).windows)
        : null;
    if (windows === null) {
      value = srcMissing("hermes usage returned no windows[]");
    } else {
      value = srcAvailable<UsageData>(
        { windows, fetched_at: new Date(now).toISOString() },
        new Date(now).toISOString(),
      );
    }
  } catch (error) {
    value = srcMissing(`hermes usage failed: ${(error as Error).message.slice(0, 200)}`);
  }
  cache = { at: now, value };
  return value;
}

function num(value: unknown): number {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "bigint") return Number(value);
  if (typeof value === "string" && Number.isFinite(Number(value))) return Number(value);
  return 0;
}

/**
 * Tokens per day summed across FORCE project Hermes homes. This is token
 * accounting, not subscription quota; the label says so.
 */
export function tokensByDay(homes: string[], options: { mainHome?: string; projectRoots?: string[] } = {}): Src<TokenTotals> {
  const byDate = new Map<string, DayTokens>();
  let readable = 0;
  let newest: string | null = null;
  for (const home of new Set(homes)) {
    const file = join(home, "state.db");
    if (!existsSync(file)) continue;
    let db: DatabaseSync | null = null;
    try {
      db = new DatabaseSync(file, { readOnly: true });
      let rows: Record<string, unknown>[];
      try {
        rows = db
          .prepare(
            `SELECT * FROM sessions WHERE started_at IS NOT NULL`,
          )
          .all() as Record<string, unknown>[];
      } catch {
        continue;
      }
      readable += 1;
      for (const row of rows) {
        if (home === options.mainHome && options.projectRoots && !options.projectRoots.some(root =>
          [row.cwd, row.git_repo_root].some(path => typeof path === "string" && (path === root || path.startsWith(root + "/"))))) continue;
        const startedAt = epochIso(row.started_at);
        if (startedAt === null) continue;
        const date = startedAt.slice(0, 10);
        if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) continue;
        const day = byDate.get(date) ?? { date, input: 0, output: 0, cacheRead: 0, reasoning: 0 };
        day.input += num(row.input_tokens);
        day.output += num(row.output_tokens);
        day.cacheRead += num(row.cache_read_tokens);
        day.reasoning += num(row.reasoning_tokens);
        byDate.set(date, day);
        if (newest === null || Date.parse(startedAt) > Date.parse(newest)) newest = startedAt;
      }
    } catch {
      continue;
    } finally {
      if (db !== null) {
        try {
          db.close();
        } catch {
          // ignore
        }
      }
    }
  }
  if (readable === 0) {
    return srcMissing("no project state.db readable");
  }
  const days = [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date));
  const total = { input: 0, output: 0, cacheRead: 0, reasoning: 0 };
  for (const day of days) {
    total.input += day.input;
    total.output += day.output;
    total.cacheRead += day.cacheRead;
    total.reasoning += day.reasoning;
  }
  return srcAvailable({ label: "tokens (not quota)", days, total }, newest);
}
