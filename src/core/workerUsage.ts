import { DatabaseSync } from "node:sqlite";
import { openSync, closeSync, fstatSync, statSync, readSync } from "node:fs";
import { join } from "node:path";
import type { Usage } from "./workerLanes.ts";

const keys = ["fresh", "cached", "written", "output", "reasoning", "modelCalls", "toolCalls"] as const;
const fields = ["input_tokens", "cache_read_tokens", "cache_write_tokens", "output_tokens", "reasoning_tokens", "api_call_count", "tool_call_count"];
export const blankUsage = (): Usage => ({
  fresh: null, cached: null, written: null, output: null, reasoning: null, modelCalls: null, toolCalls: null, allowance: null,
});

export interface SessionUsage {
  usage: Usage; anchor: number | null; systemHash: string | null; toolsHash: string | null;
  systemBytes: number | null; toolsBytes: number | null;
}

const numeric = (value: unknown) => typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;

export function sessionUsage(home: string, id: string, repo: string): SessionUsage | null {
  let db: DatabaseSync | undefined;
  try {
    db = new DatabaseSync(join(home, "state.db"), { readOnly: true });
    const row = db.prepare("SELECT * FROM sessions WHERE id=? AND (cwd=? OR git_repo_root=?)").get(id, repo, repo) as Record<string, unknown> | undefined;
    if (!row || row.model !== "deepseek-v4.1-flash" || row.billing_provider !== "opencode-go") return null;
    const usage = blankUsage();
    keys.forEach((key, index) => { usage[key] = numeric(row[fields[index]]); });
    const hash = (value: unknown) => typeof value === "string" && /^[a-f0-9]{64}$/.test(value) ? value : null;
    const systemHash = hash(row.system_prompt_hash);
    const toolsHash = hash(row.tool_names);
    const size = (key: string | null) => {
      if (!key) return null;
      try { return numeric((db!.prepare("SELECT length(CAST(prompt AS BLOB)) AS bytes FROM system_prompts WHERE hash=?").get(key) as { bytes?: unknown } | undefined)?.bytes); }
      catch { return null; }
    };
    let anchor: number | null = null;
    try { anchor = numeric(JSON.parse(String(row.model_config))._usage_anchor?.prompt_tokens); } catch { /* Unreported. */ }
    return { usage, anchor, systemHash, toolsHash, systemBytes: size(systemHash), toolsBytes: size(toolsHash) };
  } catch { return null; }
  finally { db?.close(); }
}

export function usageDelta(before: Usage | null, after: Usage | null, resumed: boolean): Usage | null {
  if (!after || (resumed && !before)) return null;
  const delta = blankUsage();
  for (const key of keys) {
    const a = after[key], b = resumed ? before![key] : 0;
    if (a !== null && b !== null && a >= b) delta[key] = a - b;
  }
  if (delta.written === 0) delta.written = null;
  if (delta.cached === 0) delta.cached = null;
  // The installed Hermes ledger has no Go allowance field. Leave it absent.
  return delta.modelCalls !== null && delta.modelCalls > 0 ? delta : null;
}

export interface LogPosition { inode: number; bytes: number }
export function logPosition(home: string): LogPosition | null {
  try { const stat = statSync(join(home, "logs", "agent.log")); return { inode: stat.ino, bytes: stat.size }; }
  catch { return null; }
}

/** Read at most 4 MiB written during this task. Rotated/truncated logs are
 * unavailable rather than accidentally using the first request of a prior task. */
export function firstRequest(home: string, before: LogPosition | null, session: string): Usage | null {
  if (!before || !/^[\w-]{1,160}$/.test(session)) return null;
  let fd: number | undefined;
  try {
    fd = openSync(join(home, "logs", "agent.log"), "r");
    const stat = fstatSync(fd);
    const size = stat.size - before.bytes;
    if (stat.ino !== before.inode || size <= 0 || size > 4 * 1024 * 1024) return null;
    const buf = Buffer.alloc(size);
    const count = readSync(fd, buf, 0, size, before.bytes);
    return parseFirstRequest(buf.toString("utf8", 0, count), session);
  } catch { return null; }
  finally { if (fd !== undefined) closeSync(fd); }
}

export function parseFirstRequest(text: string, session: string): Usage | null {
  for (const line of text.split("\n")) {
    if (!line.includes("[" + session + "]")) continue;
    const numbers = /API call #1: model=deepseek-v4\.1-flash provider=opencode-go in=(\d+) out=(\d+)\b/.exec(line);
    if (!numbers) continue;
    const read = /\bcache=(\d+)\/(\d+)/.exec(line);
    const write = /\bwrite=(\d+)\b/.exec(line);
    const cached = read ? Number(read[1]) : null;
    const written = write ? Number(write[1]) : null;
    const prompt = Number(numbers[1]);
    // Hermes omits zero reads/writes and may also omit unreported values.
    // An explicit cache read and absent write use the normalized prompt total;
    // preserve the cache-write field as unreported.
    const remainder = cached === null ? null : prompt - cached - (written ?? 0);
    return { ...blankUsage(), modelCalls: 1, promptTokens: prompt, output: Number(numbers[2]), cached, written,
      fresh: remainder === null || remainder < 0 ? null : remainder };
  }
  return null;
}
