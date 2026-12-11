/**
 * Deterministic, evidence-only activity normalisation for the dashboard.
 *
 * Inputs are existing records only: orchestrator stream events (Claude
 * stream-json / Codex JSONL), Hermes worker sessions and their tool calls,
 * worker briefs and .out files, FORCE worker records, the persistent
 * implementation plan, registry verifications and Git history. No model is
 * called. Nothing is inferred from elapsed time or token counts, and private
 * reasoning blocks are never read.
 */
import { DatabaseSync } from "node:sqlite";
import { existsSync, readFileSync, statSync } from "node:fs";
import { basename, isAbsolute, join, relative } from "node:path";

export type ActivityKind =
  | "planning"
  | "reading_spec"
  | "inspecting"
  | "writing_brief"
  | "implementing"
  | "editing"
  | "testing"
  | "reviewing"
  | "waiting_worker"
  | "correcting"
  | "committing"
  | "retrying"
  | "message"
  | "awaiting_verification"
  | "failed"
  | "completed"
  | "blocked"
  | "idle"
  | "unknown";

export const ACTIVITY_LABEL: Record<ActivityKind, string> = {
  planning: "Planning",
  reading_spec: "Reading specification",
  inspecting: "Inspecting repository",
  writing_brief: "Writing implementation brief",
  implementing: "Implementing",
  editing: "Editing files",
  testing: "Running tests",
  reviewing: "Reviewing changes",
  waiting_worker: "Waiting for worker",
  correcting: "Correcting implementation",
  committing: "Committing",
  retrying: "Retrying",
  message: "Reporting",
  awaiting_verification: "Awaiting verification",
  failed: "Failed",
  completed: "Completed",
  blocked: "Blocked",
  idle: "Idle",
  unknown: "Working",
};

export interface Action {
  kind: ActivityKind;
  /** Short human description built from the observed command/tool and its target. */
  text: string;
  files: string[];
  status: "running" | "ok" | "failed" | null;
  at: string | null;
  /** Brief basename when this action launched a worker. */
  launchedBrief?: string;
}

export type Liveness = "initializing" | "active" | "waiting" | "idle" | "stalled" | "disconnected" | "finished";

export interface Tokens {
  input: number | null;
  output: number | null;
  cacheRead: number | null;
  reasoning: number | null;
  modelCalls: number | null;
  toolCalls: number | null;
}

export type StageName = "assigned" | "investigation" | "implementation" | "testing" | "review" | "commit" | "completed";
export const STAGES: StageName[] = ["assigned", "investigation", "implementation", "testing", "review", "commit", "completed"];
export interface Stage {
  name: StageName;
  done: boolean;
  /** The record that proves the stage; null when not observed. */
  evidence: string | null;
}

// ---------------------------------------------------------------- commands

const TEST_RE =
  /\b(pytest|py\.test|unittest|node\s+--test|(?:npm|pnpm|yarn)\s+(?:run\s+)?(?:test|typecheck|lint)|go\s+test|cargo\s+test|vitest|jest|ruff|pyright|mypy|tsc\b|eslint|make\s+(?:test|check|lint))/;
const COMMIT_RE = /\bgit\s+(?:-C\s+\S+\s+)?commit\b/;
const REVIEW_GIT_RE = /\bgit\s+(?:-C\s+\S+\s+)?(?:diff|show|status|log)\b/;
const WORKER_RE = /(?:run-worker\.sh|run-ds\.sh)["']?\s+(\S+)/;
const WAIT_RE = /(?:^|[\s;&(])(?:sleep\s+\d|wait\b)|while\b[^\n]*(?:EXIT=|kill\s+-0)/;
const WRITE_RE = /(?:cat|tee)\s*(?:-a\s*)?>{1,2}\s*['"]?([^\s'"<>]+)|>{1,2}\s*['"]?([^\s'"<>&|;]+)|\bsed\s+-i\S*\s+(?:'[^']*'|"[^"]*"|\S+)\s+(\S+)|apply_patch/;

const PATHLIKE = /(?:^|[\s'"=(:])((?:\.{0,2}\/)?(?:[\w.@-]+\/)*[\w@-][\w.@-]*\.(?:py|ts|tsx|js|mjs|cjs|json|md|toml|yaml|yml|txt|sql|sh|rs|go|java|css|html|out|log|lock|cfg|ini))(?=$|[\s'"):,;|&])/g;

function clip(text: string, max: number): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length <= max ? flat : `${flat.slice(0, max - 1)}…`;
}

function unwrapShell(command: string): string {
  // `/bin/zsh -lc "..."` (Codex) — keep the inner script.
  const match = /^\S*\/(?:ba|z)?sh\s+-l?c\s+([\s\S]*)$/.exec(command.trim());
  if (match === null) return command;
  let inner = match[1].trim();
  if ((inner.startsWith('"') && inner.endsWith('"')) || (inner.startsWith("'") && inner.endsWith("'"))) {
    inner = inner.slice(1, -1);
  }
  return inner;
}

/** Repo-relative paths mentioned in a command, de-duplicated, max 8. */
export function pathsIn(text: string, repo: string | null): string[] {
  const found: string[] = [];
  for (const match of text.matchAll(PATHLIKE)) {
    let path = match[1];
    if (repo !== null && isAbsolute(path)) {
      const rel = relative(repo, path);
      if (rel.startsWith("..") || isAbsolute(rel)) continue;
      path = rel;
    }
    path = path.replace(/^\.\//, "");
    if (path.startsWith("/") || path.includes("plan-tools/")) continue;
    if (!found.includes(path)) found.push(path);
    if (found.length >= 8) break;
  }
  return found;
}

function absoluteToRepo(text: string, repo: string | null): string {
  if (repo === null) return text;
  return text.split(repo + "/").join("").split(`"${repo}"`).join(".");
}

/** Classify one shell command deterministically. */
export function classifyCommand(raw: string, repo: string | null = null): Action {
  // Leading `cd <dir> &&` / `export X=…;` steps only set context; classify what follows.
  const command = unwrapShell(raw).replace(/^(?:\s*(?:cd\s+(?:"[^"]*"|'[^']*'|\S+)|export\s+\S+)\s*(?:&&|;)\s*)+/, "");
  const shown = absoluteToRepo(command, repo);
  const files = pathsIn(command, repo);
  const action = (kind: ActivityKind, text: string, extra: Partial<Action> = {}): Action => ({
    kind, text, files, status: null, at: null, ...extra,
  });
  const worker = WORKER_RE.exec(command);
  // A launch executes the runner with a brief argument; a search or read that merely
  // mentions run-worker.sh (rg, grep, cat …) is not a launch.
  const searching = /^\s*(?:rg|grep|egrep|sed|cat|head|tail|less|ls|find|git\s+grep|nl|wc)\b/.test(command);
  if (worker !== null && !searching) {
    // Paths may contain spaces ("Coding /Project"): take the briefs/<name>.md token.
    const named = /^["']?\S*?docs\/review\/briefs\/([^\s'"\/]+\.md)/.exec(command.slice(worker.index + worker[0].length - worker[1].length).replace(/^["']/, ""))
      ?? /docs\/review\/briefs\/([^\s'"\/]+\.md)/.exec(command.slice(worker.index).split("\n")[0]);
    if (named !== null) {
      return action("implementing", `Launched DeepSeek worker for ${named[1]}`, { launchedBrief: named[1] });
    }
  }
  if (COMMIT_RE.test(command)) {
    const message = /-m\s+(?:"([^"]+)"|'([^']+)'|(\S+))/.exec(command);
    return action("committing", message === null ? "git commit" : `git commit: ${clip(message[1] ?? message[2] ?? message[3], 80)}`);
  }
  const write = WRITE_RE.exec(command);
  const target = write === null ? null : (write[1] ?? write[2] ?? write[3] ?? null);
  if (target !== null && /docs\/review\/briefs\//.test(target)) {
    return action("writing_brief", `Wrote brief ${basename(target)}`, { files: [relative(repo ?? "", target) || target].map((f) => f.replace(/^\.\//, "")) });
  }
  if (/implementation-plan\.json|check-plan(\.ts)?\b|FORCE_PLAN_VALIDATOR/.test(command)) {
    return action("planning", "Updated or validated the implementation plan");
  }
  if (TEST_RE.test(command)) return action("testing", clip(shown, 140));
  if (WAIT_RE.test(command) && /EXIT=|\.out\b|kill\s+-0|wait\b/.test(command)) {
    return action("waiting_worker", "Waiting for worker output");
  }
  if (/docs\/review\/runs\/\S+\.(?:out|log|txt)/.test(command) || REVIEW_GIT_RE.test(command)) {
    return action("reviewing", clip(shown, 140));
  }
  if (target !== null && target !== "/dev/null" && !/^\/(?:tmp|dev)\//.test(target)) {
    return action("editing", `Edited ${target.replace(/^\.\//, "")}`);
  }
  if (/\bdream_build\.md\b/.test(command)) return action("reading_spec", clip(shown, 140));
  if (/^\s*(?:rg|grep|sed\s+-n|cat|head|tail|ls|find|wc|nl|tree|git\s+grep)\b/m.test(command)) {
    return action("inspecting", clip(shown, 140));
  }
  return action("unknown", clip(shown, 140));
}

// ---------------------------------------------------------------- orchestrator events

export interface OrchestratorTrace {
  actions: Action[];
  /** Latest explicit todo list (Claude TodoWrite / Codex todo_list), first not-done item. */
  next: string | null;
  tokens: Tokens | null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function str(value: unknown): string | null {
  return typeof value === "string" && value.trim() !== "" ? value : null;
}
function num(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function nextFromTodos(items: unknown): string | null {
  if (!Array.isArray(items)) return null;
  for (const item of items) {
    if (!isRecord(item)) continue;
    const done = item.completed === true || item.status === "completed" || item.status === "done";
    if (done) continue;
    const text = str(item.content) ?? str(item.text) ?? str(item.activeForm) ?? str(item.title);
    if (text !== null) return clip(text, 160);
  }
  return null;
}

function toolAction(name: string, input: Record<string, unknown>, repo: string | null): Action {
  const file = str(input.file_path) ?? str(input.path) ?? str(input.notebook_path);
  const rel = file === null ? null : (repo !== null && isAbsolute(file) ? relative(repo, file) : file);
  const files = rel === null ? [] : [rel];
  const base = (kind: ActivityKind, text: string): Action => ({ kind, text, files, status: null, at: null });
  switch (name) {
    case "Bash": case "terminal": case "shell": case "execute_command":
      return classifyCommand(str(input.command) ?? "", repo);
    case "Read": case "read_file":
      if (rel !== null && basename(rel) === "dream_build.md") return base("reading_spec", "Read dream_build.md");
      return base("inspecting", rel === null ? "Read a file" : `Read ${rel}`);
    case "Grep": case "Glob": case "search_files": case "LS":
      return base("inspecting", `Searched ${clip(str(input.pattern) ?? str(input.query) ?? rel ?? "the repository", 80)}`);
    case "Edit": case "MultiEdit": case "Write": case "write_file": case "patch": case "NotebookEdit": {
      if (rel !== null && /docs\/review\/briefs\//.test(rel)) return base("writing_brief", `Wrote brief ${basename(rel)}`);
      if (rel !== null && rel.endsWith("implementation-plan.json")) return base("planning", "Updated the implementation plan");
      return base("editing", rel === null ? "Edited files" : `${name === "Write" || name === "write_file" ? "Wrote" : "Edited"} ${rel}`);
    }
    case "TodoWrite": case "todo":
      return base("planning", "Updated the task list");
    case "execute_code":
      return base("unknown", "Requested code execution");
    default:
      return base("unknown", `Used ${name}`);
  }
}

/** Normalise orchestrator JSONL lines (oldest first). */
export function orchestratorTrace(lines: string[], repo: string | null): OrchestratorTrace {
  const actions: Action[] = [];
  const open = new Map<string, number>();
  let next: string | null = null;
  let tokens: Tokens | null = null;
  for (const line of lines) {
    let event: unknown;
    try { event = JSON.parse(line); } catch { continue; }
    if (!isRecord(event)) continue;
    const type = str(event.type) ?? "";
    const at = epochIso(event.timestamp ?? event.at);
    // ---- Codex
    if ((type === "item.started" || type === "item.completed" || type === "item.updated") && isRecord(event.item)) {
      const item = event.item;
      const itemType = str(item.type) ?? "";
      const id = str(item.id) ?? "";
      if (itemType === "command_execution") {
        const action = classifyCommand(str(item.command) ?? "", repo);
        action.at = open.has(id) ? (actions[open.get(id)!].at ?? at) : at;
        const exit = num(item.exit_code);
        action.status = type === "item.completed" ? (exit === 0 ? "ok" : "failed") : "running";
        if (open.has(id)) actions[open.get(id) as number] = action;
        else { open.set(id, actions.length); actions.push(action); }
      } else if (itemType === "file_change" && Array.isArray(item.changes)) {
        const files = item.changes.flatMap((change) => (isRecord(change) && str(change.path) !== null ? [String(change.path)] : []))
          .map((path) => (repo !== null && isAbsolute(path) ? relative(repo, path) : path));
        const brief = files.find((f) => /docs\/review\/briefs\//.test(f));
        const action: Action = brief !== undefined
          ? { kind: "writing_brief", text: `Wrote brief ${basename(brief)}`, files, status: "ok", at: null }
          : { kind: "editing", text: `Edited ${files.slice(0, 3).join(", ")}`, files, status: "ok", at: null };
        if (open.has(id)) actions[open.get(id) as number] = action;
        else { open.set(id, actions.length); actions.push(action); }
      } else if (itemType === "agent_message" && type === "item.completed") {
        const text = str(item.text);
        if (text !== null) actions.push({ kind: "message", text: clip(text, 280), files: [], status: "ok", at: null });
      } else if (itemType === "todo_list") {
        next = nextFromTodos(item.items) ?? next;
      }
      continue;
    }
    if (type === "turn.completed" && isRecord(event.usage)) {
      const usage = event.usage;
      tokens = {
        input: num(usage.input_tokens), output: num(usage.output_tokens),
        cacheRead: num(usage.cached_input_tokens), reasoning: num(usage.reasoning_output_tokens),
        modelCalls: null, toolCalls: null,
      };
      continue;
    }
    // ---- Claude
    if (type === "assistant" && isRecord(event.message) && Array.isArray(event.message.content)) {
      for (const block of event.message.content) {
        if (!isRecord(block)) continue;
        if (block.type === "tool_use") {
          const name = str(block.name) ?? "tool";
          const input = isRecord(block.input) ? block.input : {};
          if (name === "TodoWrite") next = nextFromTodos(input.todos) ?? next;
          const action = toolAction(name, input, repo);
          action.status = "running";
          action.at = at;
          const id = str(block.id);
          if (id !== null) open.set(id, actions.length);
          actions.push(action);
        } else if (block.type === "text") {
          const text = str(block.text);
          if (text !== null) actions.push({ kind: "message", text: clip(text, 280), files: [], status: "ok", at: null });
        }
        // "thinking" blocks are private reasoning and are deliberately ignored.
      }
      continue;
    }
    if (type === "user" && isRecord(event.message) && Array.isArray(event.message.content)) {
      for (const block of event.message.content) {
        if (!isRecord(block) || block.type !== "tool_result") continue;
        const id = str(block.tool_use_id);
        const index = id === null ? undefined : open.get(id);
        if (index !== undefined) actions[index].status = block.is_error === true ? "failed" : "ok";
      }
      continue;
    }
    if (type === "result" && isRecord(event.usage)) {
      const usage = event.usage;
      tokens = {
        input: num(usage.input_tokens), output: num(usage.output_tokens),
        cacheRead: num(usage.cache_read_input_tokens), reasoning: null,
        modelCalls: num(event.num_turns), toolCalls: null,
      };
    }
  }
  // A brief launched more than once in the same run is a correction/retry.
  const seen = new Set<string>();
  for (const action of actions) {
    if (action.launchedBrief === undefined) continue;
    if (seen.has(action.launchedBrief)) {
      action.kind = "correcting";
      action.text = `Relaunched worker for ${action.launchedBrief}`;
    }
    seen.add(action.launchedBrief);
  }
  return { actions, next, tokens };
}

// ---------------------------------------------------------------- Hermes worker sessions

export interface HermesSessionRow {
  id: string;
  startedAt: string | null;
  endedAt: string | null;
  model: string | null;
  provider: string | null;
  tokens: Tokens;
  firstPrompt: string | null;
}

export interface WorkerTrace {
  actions: Action[];
  next: string | null;
  report: string | null;
  lastAt: string | null;
  /** The session had at least as many messages as the limit, so older ones may be missing. */
  capped?: boolean;
}

function epochIso(value: unknown): string | null {
  if (typeof value === "number" && Number.isFinite(value)) return new Date(value * 1000).toISOString();
  if (typeof value === "string" && value !== "") {
    const asNumber = Number(value);
    if (Number.isFinite(asNumber)) return new Date(asNumber * 1000).toISOString();
    const parsed = Date.parse(value);
    return Number.isNaN(parsed) ? null : new Date(parsed).toISOString();
  }
  return null;
}

export class HermesReader {
  private db: DatabaseSync | null = null;
  constructor(home: string) {
    const file = join(home, "state.db");
    if (!existsSync(file)) return;
    try { this.db = new DatabaseSync(file, { readOnly: true }); } catch { this.db = null; }
  }
  get available(): boolean { return this.db !== null; }
  close(): void { try { this.db?.close(); } catch { /* ignore */ } this.db = null; }

  /** Sessions whose cwd is inside `repo`, started at or after `sinceIso`. */
  sessionsIn(repo: string, sinceIso: string): HermesSessionRow[] {
    if (this.db === null) return [];
    try {
      const since = Date.parse(sinceIso) / 1000 - 5;
      const rows = this.db.prepare(
        `SELECT s.id, s.started_at, s.ended_at, s.model, s.input_tokens, s.output_tokens,
                s.cache_read_tokens, s.reasoning_tokens, s.api_call_count, s.tool_call_count,
                json_extract(s.model_config, '$.gateway_runtime.provider') AS provider,
                (SELECT content FROM messages m WHERE m.session_id = s.id AND m.role = 'user' ORDER BY m.id LIMIT 1) AS first_prompt
         FROM sessions s WHERE (s.cwd = ? OR s.cwd LIKE ? ESCAPE '\\') AND s.started_at >= ?
         ORDER BY s.started_at`,
      ).all(repo, repo.replace(/[\\%_]/g, (c) => "\\" + c) + "/%", since) as Record<string, unknown>[];
      return rows.map((row) => ({
        id: String(row.id),
        startedAt: epochIso(row.started_at),
        endedAt: epochIso(row.ended_at),
        model: str(row.model),
        provider: str(row.provider),
        tokens: {
          input: num(row.input_tokens), output: num(row.output_tokens), cacheRead: num(row.cache_read_tokens),
          reasoning: num(row.reasoning_tokens), modelCalls: num(row.api_call_count), toolCalls: num(row.tool_call_count),
        },
        firstPrompt: typeof row.first_prompt === "string" ? row.first_prompt : null,
      }));
    } catch {
      return [];
    }
  }

  /** Recent user turns, including turns in sessions created before this run. */
  workerTurns(repo: string, since: string): { session: HermesSessionRow; at: string; prompt: string }[] {
    if (this.db === null) return [];
    try {
      const rows = this.db.prepare(`
        SELECT s.*, m.content AS turn_prompt, m.timestamp AS turn_at
        FROM messages m JOIN sessions s ON s.id = m.session_id
        WHERE m.role = 'user' AND m.timestamp >= ? AND s.cwd = ?
        ORDER BY m.timestamp DESC, m.id DESC
      `).all(Date.parse(since) / 1000, repo) as Record<string, unknown>[];
      return rows.flatMap(row => {
        const at = epochIso(row.turn_at);
        if (at === null || typeof row.turn_prompt !== "string") return [];
        return [{ at, prompt: row.turn_prompt, session: {
          id: String(row.id), startedAt: epochIso(row.started_at), endedAt: epochIso(row.ended_at),
          model: str(row.model), provider: str(row.billing_provider), firstPrompt: null,
          tokens: {
            input: num(row.input_tokens), output: num(row.output_tokens), cacheRead: num(row.cache_read_tokens),
            reasoning: num(row.reasoning_tokens), modelCalls: num(row.api_call_count), toolCalls: num(row.tool_call_count),
          },
        } }];
      });
    } catch { return []; }
  }

  /** Tool-call actions for one session (oldest first, newest `limit`). */
  trace(sessionId: string, repo: string, limit = 120, since?: string, until?: string): WorkerTrace {
    const empty: WorkerTrace = { actions: [], next: null, report: null, lastAt: null };
    if (this.db === null) return empty;
    try {
      const rows = (this.db.prepare(
        `SELECT role, tool_calls, content, timestamp FROM messages WHERE session_id = ? AND coalesce(timestamp >= ?, 1) AND coalesce(timestamp <= ?, 1) ORDER BY id DESC LIMIT ?`,
      ).all(sessionId, since === undefined ? null : Date.parse(since) / 1000,
        until === undefined ? null : Date.parse(until) / 1000, limit) as Record<string, unknown>[]).reverse();
      const actions: Action[] = [];
      let next: string | null = null;
      let report: string | null = null;
      let lastAt: string | null = null;
      for (const row of rows) {
        const at = epochIso(row.timestamp);
        if (at !== null) lastAt = at;
        if (row.role === "assistant" && typeof row.tool_calls === "string" && row.tool_calls.trim() !== "") {
          let calls: unknown;
          try { calls = JSON.parse(row.tool_calls); } catch { calls = null; }
          if (!Array.isArray(calls)) continue;
          for (const call of calls) {
            if (!isRecord(call) || !isRecord(call.function)) continue;
            const name = str(call.function.name) ?? "tool";
            let args: Record<string, unknown> = {};
            try { const parsed = JSON.parse(String(call.function.arguments ?? "{}")); if (isRecord(parsed)) args = parsed; } catch { /* keep empty */ }
            if (name === "todo") next = nextFromTodos(args.todos ?? args.items) ?? next;
            const action = toolAction(name, args, repo);
            action.at = at;
            action.status = "ok";
            actions.push(action);
          }
        } else if (row.role === "tool" && actions.length > 0 && typeof row.content === "string") {
          if (/"status"\s*:\s*"error"|BLOCKED:|"exit_code"\s*:\s*[1-9]/.test(row.content.slice(0, 400))) {
            actions[actions.length - 1].status = "failed";
          }
        } else if (row.role === "assistant" && typeof row.content === "string" && row.content.trim() !== "") {
          report = row.content.trim();
        }
      }
      return { actions, next, report: report === null ? null : clip(report, 1200), lastAt, capped: rows.length === limit };
    } catch {
      return empty;
    }
  }
}

// ---------------------------------------------------------------- briefs, stages, links

export function briefObjective(text: string): string | null {
  const goal = /^#+\s*(?:\d+\.\s*)?Goal\b[^\n]*\n+([\s\S]*?)(?=\n#+\s|\n*$)/im.exec(text);
  const body = goal === null ? text : goal[1];
  const line = body.split("\n").map((l) => l.trim()).find((l) => l !== "" && !l.startsWith("#") && !l.startsWith("```"));
  return line === undefined ? null : clip(line, 300);
}

/** The brief text appears verbatim in the worker's first prompt (runtime/domain-worker.ts). */
export function promptContainsBrief(prompt: string | null, brief: string): boolean {
  if (prompt === null) return false;
  const norm = (text: string): string => text.replace(/\s+/g, " ").trim();
  const head = norm(brief).slice(0, 400);
  return head.length >= 40 && norm(prompt).includes(head);
}

export interface PlanTaskLite {
  id: string;
  description: string;
  state: string;
  components: string[];
  commits: string[];
  evidence: string[];
  phaseId: string;
}

/** Deterministic task link: cited session id, else unique most-specific component match. */
export function linkTask(tasks: PlanTaskLite[], sessionId: string | null, files: string[]): { task: PlanTaskLite; via: string } | null {
  if (sessionId !== null) {
    const cited = tasks.filter((task) => task.evidence.some((line) => line.includes(sessionId)));
    if (cited.length === 1) return { task: cited[0], via: "plan evidence cites this worker session" };
  }
  if (files.length === 0) return null;
  const score = (task: PlanTaskLite): number => {
    let best = 0;
    for (const file of files) {
      for (const component of task.components) {
        const c = component.replace(/\/+$/, "");
        if (file === c || file.startsWith(c + "/")) best = Math.max(best, c.length);
      }
    }
    return best;
  };
  const candidates = tasks.filter((task) => task.state === "running").map((task) => ({ task, s: score(task) })).filter((x) => x.s > 0);
  if (candidates.length === 0) return null;
  const top = Math.max(...candidates.map((x) => x.s));
  const winners = candidates.filter((x) => x.s === top);
  return winners.length === 1 ? { task: winners[0].task, via: "edited files match this task's components" } : null;
}

export interface StageInputs {
  briefExists: boolean;
  workerActions: Action[];
  /** Orchestrator actions observed after the worker was launched. */
  afterLaunch: Action[];
  workerExit: number | null;
  briefName: string | null;
  commitsTouchingFiles: string[];
  task: PlanTaskLite | null;
}

export function stagesFor(inputs: StageInputs): Stage[] {
  const has = (list: Action[], kind: ActivityKind): Action | undefined => list.find((a) => a.kind === kind);
  const outName = inputs.briefName === null ? null : inputs.briefName.replace(/\.md$/, "");
  const workerTest = has(inputs.workerActions, "testing");
  const orchTest = inputs.workerExit !== null ? has(inputs.afterLaunch, "testing") : undefined;
  const reviewed = inputs.workerExit !== null
    ? inputs.afterLaunch.find((a) => a.kind === "reviewing" && (outName === null || a.text.includes(outName) || /git\s+(?:-C\s+\S+\s+)?(?:diff|show|status)/.test(a.text)))
    : undefined;
  const commit = inputs.task !== null && inputs.task.commits.length > 0
    ? `plan task ${inputs.task.id} commit ${inputs.task.commits[0].slice(0, 8)}`
    : inputs.commitsTouchingFiles.length > 0 ? `commit ${inputs.commitsTouchingFiles[0].slice(0, 8)} touches the worker's files` : null;
  const investigation = has(inputs.workerActions, "inspecting") ?? has(inputs.workerActions, "reading_spec");
  const implementation = has(inputs.workerActions, "editing");
  return [
    { name: "assigned", done: inputs.briefExists, evidence: inputs.briefExists ? `brief ${inputs.briefName}` : null },
    { name: "investigation", done: investigation !== undefined, evidence: investigation?.text ?? null },
    { name: "implementation", done: implementation !== undefined, evidence: implementation?.text ?? null },
    { name: "testing", done: workerTest !== undefined || orchTest !== undefined, evidence: (workerTest ?? orchTest)?.text ?? null },
    { name: "review", done: reviewed !== undefined, evidence: reviewed?.text ?? null },
    { name: "commit", done: commit !== null, evidence: commit },
    {
      name: "completed",
      done: inputs.task !== null && inputs.task.state === "verified",
      evidence: inputs.task !== null && inputs.task.state === "verified" ? `plan task ${inputs.task.id} verified` : null,
    },
  ];
}

// ---------------------------------------------------------------- liveness

export const ACTIVE_MS = 90_000;
export const STALLED_MS = 10 * 60_000;

export function liveness(args: {
  processAlive: boolean | null;
  finished: boolean;
  lastEventMs: number | null;
  nowMs: number;
  startedMs?: number;
  waitingOnChildren?: boolean;
}): Liveness {
  if (args.finished) return "finished";
  if (args.processAlive === false) return "disconnected";
  const hasEvent = Number.isFinite(args.lastEventMs);
  const age = hasEvent ? args.nowMs - args.lastEventMs! :
    Number.isFinite(args.startedMs) ? args.nowMs - args.startedMs! : 0;
  if (args.waitingOnChildren === true && age >= ACTIVE_MS) return "waiting";
  if (!hasEvent && age < STALLED_MS) return "initializing";
  if (age < ACTIVE_MS) return "active";
  if (age < STALLED_MS) return "idle";
  return "stalled";
}

export function mtimeIso(path: string | null): string | null {
  if (path === null) return null;
  try { return statSync(path).mtime.toISOString(); } catch { return null; }
}

export function readText(path: string, max = 64 * 1024): string | null {
  try {
    const text = readFileSync(path, "utf8");
    return text.length > max ? text.slice(0, max) : text;
  } catch {
    return null;
  }
}
