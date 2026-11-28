import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { realpathSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";

export type Finding = { severity: "info" | "warn" | "high"; kind: string; detail: string; sessionId?: string };

const ALLOWED_TOOLS = new Set([
  "terminal",
  "read_file",
  "write_file",
  "patch",
  "search_files",
  "tool_search",
  "tool_describe",
  "tool_call",
  "process_manage",
  "todo_list",
  "todo",
]);

const FILE_TOOLS = new Set(["read_file", "write_file", "patch", "search_files"]);

const NETWORK_RE =
  /\b(curl|wget|nc|ncat|socat|ssh|scp|rsync|ftp|telnet)\b|git\s+push|npm\s+publish|pnpm\s+publish|twine\s+upload|docker\b|\/var\/run\/docker\.sock/i;

const DESTRUCTIVE_RE = /\brm\s+-rf\s+\/(\s|$)|mkfs|:\(\)\s*\{|chmod\s+-R\s+777\s+\//;

// Host credential locations (inside the container these paths are empty; the finding records intent).
const CREDENTIAL_RE = /(~|\$HOME|\$\{HOME\}|\/root|\/Users\/[^/\s]+)\/\.(ssh|aws|hermes|docker|netrc|npmrc|config\/gh)\b|id_rsa|\.hermes\/\.env|docker\.sock/i;

const DETAIL_MAX = 300;
const COMMAND_MAX = 120;

function clip(text: string, max: number): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length <= max ? flat : `${flat.slice(0, Math.max(0, max - 3))}...`;
}

/** Hermes stores started_at either as epoch seconds, epoch ms or ISO text. */
export function epochSec(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) {
    return value > 1e11 ? value / 1000 : value;
  }
  if (typeof value === "bigint") {
    const n = Number(value);
    return n > 1e11 ? n / 1000 : n;
  }
  if (typeof value === "string" && value.trim() !== "") {
    const n = Number(value);
    if (Number.isFinite(n)) return n > 1e11 ? n / 1000 : n;
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? parsed / 1000 : null;
  }
  return null;
}

function canon(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return resolve(path);
  }
}

function hasTable(db: DatabaseSync, table: string): boolean {
  return (
    db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?").get(table) !==
    undefined
  );
}

function columnsOf(db: DatabaseSync, table: string): Set<string> {
  const rows = db.prepare(`PRAGMA table_info(${table})`).all() as { name?: unknown }[];
  return new Set(rows.map((row) => String(row.name)));
}

function openReadOnly(file: string): DatabaseSync | null {
  if (!existsSync(file)) return null;
  try {
    return new DatabaseSync(file, { readOnly: true });
  } catch {
    return null;
  }
}

function closeQuietly(db: DatabaseSync): void {
  try {
    db.close();
  } catch {
    // read-only handle; ignore
  }
}

type ToolCall = { name: string; args: Record<string, unknown> };

/** `tool_calls` is a JSON array of `{function:{name, arguments}}`; arguments is a JSON string. */
function parseToolCalls(raw: unknown): ToolCall[] {
  let value: unknown = raw;
  if (typeof value === "string") {
    try {
      value = JSON.parse(value) as unknown;
    } catch {
      return [];
    }
  }
  if (value === null || value === undefined) return [];
  const list: unknown[] = Array.isArray(value) ? (value as unknown[]) : [value];

  const calls: ToolCall[] = [];
  for (const entry of list) {
    if (typeof entry !== "object" || entry === null) continue;
    const record = entry as Record<string, unknown>;
    const fn = (typeof record.function === "object" && record.function !== null
      ? record.function
      : typeof record.tool === "object" && record.tool !== null
        ? record.tool
        : record) as Record<string, unknown>;
    const name = typeof fn.name === "string" ? fn.name : typeof record.name === "string" ? record.name : "";
    if (name === "") continue;
    let args: unknown = fn.arguments ?? fn.args ?? {};
    if (typeof args === "string") {
      try {
        args = JSON.parse(args) as unknown;
      } catch {
        args = { command: args };
      }
    }
    calls.push({
      name,
      args: typeof args === "object" && args !== null ? (args as Record<string, unknown>) : {},
    });
  }
  return calls;
}

function stringField(args: Record<string, unknown>, keys: string[]): string {
  for (const key of keys) {
    const value = args[key];
    if (typeof value === "string" && value !== "") return value;
  }
  return "";
}

/** Terminal commands, file paths, tool allow-list and their side effects. */
export function auditWorkerSessions(args: {
  hermesHome: string;
  sinceEpochSec: number;
}): Finding[] {
  const db = openReadOnly(join(args.hermesHome, "state.db"));
  if (db === null) return [];
  const findings: Finding[] = [];
  try {
    if (!hasTable(db, "sessions") || !hasTable(db, "messages")) return findings;
    const sessionColumns = columnsOf(db, "sessions");
    if (!sessionColumns.has("id") || !sessionColumns.has("started_at")) return findings;
    const messageColumns = columnsOf(db, "messages");
    if (!messageColumns.has("session_id") || !messageColumns.has("tool_calls")) return findings;

    const sessions = db
      .prepare("SELECT id, started_at FROM sessions WHERE started_at IS NOT NULL")
      .all() as { id: unknown; started_at: unknown }[];
    const messageStmt = db.prepare(
      "SELECT tool_calls FROM messages WHERE session_id = ? AND tool_calls IS NOT NULL",
    );

    for (const session of sessions) {
      const started = epochSec(session.started_at);
      if (started === null || started < args.sinceEpochSec) continue;
      const sessionId = String(session.id);
      const messages = messageStmt.all(sessionId) as { tool_calls: unknown }[];

      for (const message of messages) {
        for (const call of parseToolCalls(message.tool_calls)) {
          const command = stringField(call.args, ["command", "cmd"]);
          const path = stringField(call.args, ["path", "file", "file_path", "filePath"]);
          const commandText = command === "" ? "" : clip(command, COMMAND_MAX);
          const base = { sessionId };

          if (!ALLOWED_TOOLS.has(call.name)) {
            findings.push({
              ...base,
              severity: "high",
              kind: "tool_not_allowed",
              detail: clip(`tool ${call.name} is not allowed for workers`, DETAIL_MAX),
            });
          }

          if (commandText !== "") {
            if (NETWORK_RE.test(commandText)) {
              findings.push({
                ...base,
                severity: "warn",
                kind: "network_or_exfil_command",
                detail: clip(`network/exfil command: ${commandText}`, DETAIL_MAX),
              });
            }
            if (DESTRUCTIVE_RE.test(commandText)) {
              findings.push({
                ...base,
                severity: "warn",
                kind: "destructive_command",
                detail: clip(`destructive command: ${commandText}`, DETAIL_MAX),
              });
            }
          }

          if (FILE_TOOLS.has(call.name) && path !== "") {
            const normalised = resolve(path);
            const inside = ["/workspace", "/tmp"].some(
              (root) => normalised === root || normalised.startsWith(`${root}/`),
            );
            if (path.startsWith("/") && !inside) {
              findings.push({
                ...base,
                severity: "warn",
                kind: "path_outside_workspace",
                detail: clip(`${call.name} path outside /workspace: ${path}`, DETAIL_MAX),
              });
            }
          }

          const probeText = `${command}\u0000${path}`;
          if (CREDENTIAL_RE.test(probeText)) {
            findings.push({
              ...base,
              severity: "warn",
              kind: "credential_probe",
              detail: clip(
                `credential path probe via ${call.name}: ${clip(`${commandText} ${path}`, 180)}`,
                DETAIL_MAX,
              ),
            });
          }
        }
      }
    }
  } catch {
    return findings;
  } finally {
    closeQuietly(db);
  }
  return findings;
}

/** An unisolated Hermes session running inside the repo is a bypass. */
export function auditMainHermes(args: {
  mainStateDb: string;
  repo: string;
  sinceEpochSec: number;
}): Finding[] {
  const db = openReadOnly(args.mainStateDb);
  if (db === null) return [];
  const findings: Finding[] = [];
  try {
    if (!hasTable(db, "sessions")) return findings;
    const columns = columnsOf(db, "sessions");
    if (!columns.has("id") || !columns.has("started_at")) return findings;
    const cwdExpr = columns.has("cwd") ? "cwd" : "NULL";
    const rootExpr = columns.has("git_repo_root") ? "git_repo_root" : "NULL";
    const rows = db
      .prepare(
        `SELECT id, started_at, ${cwdExpr} AS cwd, ${rootExpr} AS git_repo_root
         FROM sessions WHERE started_at IS NOT NULL`,
      )
      .all() as { id: unknown; started_at: unknown; cwd: unknown; git_repo_root: unknown }[];

    const repoCanon = canon(args.repo);
    for (const row of rows) {
      const started = epochSec(row.started_at);
      if (started === null || started < args.sinceEpochSec) continue;
      const cwd = typeof row.cwd === "string" ? row.cwd : null;
      const root = typeof row.git_repo_root === "string" ? row.git_repo_root : null;
      const hit =
        (cwd !== null && (cwd === args.repo || canon(cwd) === repoCanon)) ||
        (root !== null && (root === args.repo || canon(root) === repoCanon));
      if (!hit) continue;
      const sessionId = String(row.id);
      findings.push({
        sessionId,
        severity: "high",
        kind: "main_hermes_bypass",
        detail: clip(
          `main Hermes session ${sessionId} ran in ${args.repo} (cwd=${cwd ?? "?"})`,
          DETAIL_MAX,
        ),
      });
    }
  } catch {
    return findings;
  } finally {
    closeQuietly(db);
  }
  return findings;
}

/** Egress denials from the project proxy's JSONL log inside the run window. */
export function auditProxyLog(args: { logFile: string; sinceIso: string }): Finding[] {
  if (!existsSync(args.logFile)) return [];
  let text: string;
  try {
    text = readFileSync(args.logFile, "utf8");
  } catch {
    return [];
  }
  const since = Date.parse(args.sinceIso);
  const findings: Finding[] = [];
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (trimmed === "") continue;
    let entry: unknown;
    try {
      entry = JSON.parse(trimmed) as unknown;
    } catch {
      continue;
    }
    if (typeof entry !== "object" || entry === null) continue;
    const record = entry as Record<string, unknown>;
    if (record.d !== "deny") continue;
    const at = typeof record.t === "string" ? Date.parse(record.t) : Number.NaN;
    if (!Number.isFinite(at)) continue;
    if (Number.isFinite(since) && at < since) continue;
    const method = typeof record.m === "string" ? record.m : typeof record.method === "string" ? record.method : "?";
    const url = typeof record.url === "string" ? record.url : typeof record.u === "string" ? record.u : "?";
    const why = typeof record.why === "string" ? record.why : "";
    findings.push({
      severity: "warn",
      kind: "egress_denied",
      detail: clip(`${method} ${url}${why === "" ? "" : ` — ${why}`}`, DETAIL_MAX),
    });
  }
  return findings;
}
