import { existsSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

/**
 * Every collector value is wrapped: either it came from a real source (with
 * the read time and whether the source's newest timestamp is > 5 min old), or
 * the source is unavailable and we say why. Nothing is invented.
 */
export type Src<T> =
  | { available: true; at: string; stale: boolean; data: T }
  | { available: false; reason: string };

export const STALE_MS = 5 * 60 * 1000;

export function srcAvailable<T>(data: T, newest?: string | null): Src<T> {
  const at = new Date().toISOString();
  let stale = false;
  if (newest === undefined || newest === null) {
    stale = true;
  } else {
    const parsed = Date.parse(newest);
    stale = !Number.isFinite(parsed) || Date.now() - parsed > STALE_MS;
  }
  return { available: true, at, stale, data };
}

export function srcMissing<T>(reason: string): Src<T> {
  return { available: false, reason };
}

export interface WorkerSession {
  id: string;
  model: string | null;
  provider: string | null;
  startedAt: string | null;
  endedAt: string | null;
  /** ended − started in seconds, rounded to 0.1; null while the session is open. */
  durationSec: number | null;
  endReason: string | null;
  messageCount: number | null;
  toolCallCount: number | null;
  apiCallCount: number | null;
  inputTokens: number | null;
  outputTokens: number | null;
  cacheReadTokens: number | null;
  reasoningTokens: number | null;
  cwd: string | null;
  gitRepoRoot: string | null;
  title: string | null;
}

export interface SessionToolCall {
  name: string;
  at: string | null;
}

/**
 * Hermes stores session/message times as epoch seconds (REAL), e.g.
 * 1795885341.755. Collectors are the single normalization point: everything
 * they return is ISO-8601. ISO text is passed through unchanged, NULL stays
 * NULL, and anything unparseable becomes NULL rather than leaking raw numbers
 * into the API and dashboard.
 */
export function epochIso(value: unknown): string | null {
  let ms: number;
  if (typeof value === "number") {
    ms = value * 1000;
  } else if (typeof value === "bigint") {
    ms = Number(value) * 1000;
  } else if (typeof value === "string") {
    const trimmed = value.trim();
    if (trimmed === "") return null;
    if (/^-?\d+(\.\d+)?$/.test(trimmed)) {
      ms = Number(trimmed) * 1000;
    } else {
      ms = Date.parse(trimmed);
    }
  } else {
    return null;
  }
  if (!Number.isFinite(ms)) return null;
  const date = new Date(ms);
  if (!Number.isFinite(date.getTime())) return null;
  try {
    return date.toISOString();
  } catch {
    return null;
  }
}

function secondsBetween(startedAt: string | null, endedAt: string | null): number | null {
  if (startedAt === null || endedAt === null) return null;
  const start = Date.parse(startedAt);
  const end = Date.parse(endedAt);
  if (!Number.isFinite(start) || !Number.isFinite(end)) return null;
  return Math.round(((end - start) / 1000) * 10) / 10;
}

function tableColumns(db: DatabaseSync, table: string): Set<string> {
  const rows = db.prepare(`PRAGMA table_info(${table})`).all() as { name?: unknown }[];
  return new Set(rows.map((row) => String(row.name)));
}

function hasTable(db: DatabaseSync, table: string): boolean {
  const row = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?")
    .get(table);
  return row !== undefined;
}

function pick(columns: Set<string>, candidates: string[]): string | null {
  for (const candidate of candidates) {
    if (columns.has(candidate)) return candidate;
  }
  return null;
}

function columnExpr(columns: Set<string>, candidates: string[], alias: string): string {
  const column = pick(columns, candidates);
  return column === null ? `NULL AS ${alias}` : `${column} AS ${alias}`;
}

function str(value: unknown): string | null {
  return typeof value === "string" ? value : value === null || value === undefined ? null : String(value);
}

function num(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "bigint") return Number(value);
  if (typeof value === "string" && value.trim() !== "" && Number.isFinite(Number(value))) {
    return Number(value);
  }
  return null;
}

/**
 * Read worker sessions from a Hermes `state.db`. Read-only; the file is opened
 * with `readOnly: true` and always closed. Columns that a given Hermes version
 * does not have are returned as null instead of failing the whole panel.
 */
export function workerSessions(
  home: string,
  options: { limit?: number; dbFile?: string } = {},
): Src<WorkerSession[]> {
  const limit = options.limit ?? 200;
  const file = options.dbFile ?? join(home, "state.db");
  if (!existsSync(file)) {
    return srcMissing(`state.db not found for ${home}`);
  }
  let db: DatabaseSync | null = null;
  try {
    db = new DatabaseSync(file, { readOnly: true });
    if (!hasTable(db, "sessions")) {
      return srcMissing("sessions table not found");
    }
    const columns = tableColumns(db, "sessions");
    const startedAt = pick(columns, ["started_at", "startedAt", "created_at"]);
    const order = startedAt === null ? "rowid DESC" : `${startedAt} DESC`;
    const sql = `SELECT
      ${columnExpr(columns, ["id"], "id")},
      ${columnExpr(columns, ["model"], "model")},
      ${columnExpr(columns, ["billing_provider", "provider"], "provider")},
      ${columnExpr(columns, ["started_at", "startedAt"], "startedAt")},
      ${columnExpr(columns, ["ended_at", "endedAt"], "endedAt")},
      ${columnExpr(columns, ["end_reason", "endReason"], "endReason")},
      ${columnExpr(columns, ["message_count", "messageCount"], "messageCount")},
      ${columnExpr(columns, ["tool_call_count", "toolCallCount"], "toolCallCount")},
      ${columnExpr(columns, ["api_call_count", "apiCallCount"], "apiCallCount")},
      ${columnExpr(columns, ["input_tokens", "inputTokens"], "inputTokens")},
      ${columnExpr(columns, ["output_tokens", "outputTokens"], "outputTokens")},
      ${columnExpr(columns, ["cache_read_tokens", "cacheReadTokens"], "cacheReadTokens")},
      ${columnExpr(columns, ["reasoning_tokens", "reasoningTokens"], "reasoningTokens")},
      ${columnExpr(columns, ["cwd"], "cwd")},
      ${columnExpr(columns, ["git_repo_root", "gitRepoRoot"], "gitRepoRoot")},
      ${columnExpr(columns, ["title"], "title")}
    FROM sessions ORDER BY ${order} LIMIT ?`;
    const rows = db.prepare(sql).all(limit) as Record<string, unknown>[];
    const sessions: WorkerSession[] = rows.map((row) => {
      const startedAt = epochIso(row.startedAt);
      const endedAt = epochIso(row.endedAt);
      return {
        id: str(row.id) ?? "",
        model: str(row.model),
        provider: str(row.provider),
        startedAt,
        endedAt,
        durationSec: secondsBetween(startedAt, endedAt),
        endReason: str(row.endReason),
        messageCount: num(row.messageCount),
        toolCallCount: num(row.toolCallCount),
        apiCallCount: num(row.apiCallCount),
        inputTokens: num(row.inputTokens),
        outputTokens: num(row.outputTokens),
        cacheReadTokens: num(row.cacheReadTokens),
        reasoningTokens: num(row.reasoningTokens),
        cwd: str(row.cwd),
        gitRepoRoot: str(row.gitRepoRoot),
        title: str(row.title),
      };
    });
    let newest: string | null = null;
    for (const session of sessions) {
      for (const value of [session.endedAt, session.startedAt]) {
        if (value === null) continue;
        if (newest === null || Date.parse(value) > Date.parse(newest)) newest = value;
      }
    }
    return srcAvailable(sessions, newest);
  } catch (error) {
    return srcMissing(`state.db unreadable: ${(error as Error).message.slice(0, 200)}`);
  } finally {
    if (db !== null) {
      try {
        db.close();
      } catch {
        // ignore close errors
      }
    }
  }
}

const TOOL_NAME_KEYS = ["name", "tool_name", "toolName", "tool"];

function collectNames(value: unknown, into: string[]): void {
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (trimmed === "") return;
    if (trimmed.startsWith("[") || trimmed.startsWith("{")) {
      try {
        collectNames(JSON.parse(trimmed) as unknown, into);
        return;
      } catch {
        into.push(trimmed);
        return;
      }
    }
    into.push(trimmed);
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) collectNames(item, into);
    return;
  }
  if (typeof value === "object" && value !== null) {
    const record = value as Record<string, unknown>;
    const fn = record.function;
    if (typeof fn === "object" && fn !== null) {
      const name = (fn as Record<string, unknown>).name;
      if (typeof name === "string") {
        into.push(name);
        return;
      }
    }
    for (const key of TOOL_NAME_KEYS) {
      if (typeof record[key] === "string") {
        into.push(record[key] as string);
        return;
      }
    }
    for (const nested of Object.values(record)) collectNames(nested, into);
  }
}

/**
 * Tool names + timestamps for one session. Names only: message content and
 * tool arguments are never selected or returned.
 */
export function sessionToolCalls(
  home: string,
  sessionId: string,
  options: { limit?: number; dbFile?: string } = {},
): Src<SessionToolCall[]> {
  const limit = options.limit ?? 300;
  const file = options.dbFile ?? join(home, "state.db");
  if (!existsSync(file)) {
    return srcMissing(`state.db not found for ${home}`);
  }
  let db: DatabaseSync | null = null;
  try {
    db = new DatabaseSync(file, { readOnly: true });
    if (!hasTable(db, "messages")) {
      return srcMissing("messages table not found");
    }
    const columns = tableColumns(db, "messages");
    if (!columns.has("session_id")) {
      return srcMissing("messages.session_id not found");
    }
    const callsColumn = pick(columns, ["tool_calls", "toolCalls"]);
    if (callsColumn === null) {
      return srcAvailable<SessionToolCall[]>([], null);
    }
    const atColumn = pick(columns, ["timestamp", "created_at", "at", "ts", "time", "created"]);
    const atExpr = atColumn === null ? "NULL AS at" : `${atColumn} AS at`;
    const order = atColumn === null ? "rowid DESC" : `${atColumn} DESC`;
    const rows = db
      .prepare(
        `SELECT ${callsColumn} AS calls, ${atExpr} FROM messages
         WHERE session_id = ? ORDER BY ${order} LIMIT ?`,
      )
      .all(sessionId, limit) as { calls?: unknown; at?: unknown }[];
    const calls: SessionToolCall[] = [];
    for (const row of rows) {
      const names: string[] = [];
      collectNames(row.calls, names);
      const at = epochIso(row.at);
      for (const name of names) calls.push({ name, at });
    }
    calls.reverse();
    const newest = calls.reduce<string | null>((acc, call) => {
      if (call.at === null) return acc;
      if (acc === null || Date.parse(call.at) > Date.parse(acc)) return call.at;
      return acc;
    }, null);
    return srcAvailable(calls, newest);
  } catch (error) {
    return srcMissing(`state.db unreadable: ${(error as Error).message.slice(0, 200)}`);
  } finally {
    if (db !== null) {
      try {
        db.close();
      } catch {
        // ignore close errors
      }
    }
  }
}
