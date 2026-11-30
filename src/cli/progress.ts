/**
 * Concise terminal progress lines for Claude and Codex JSONL stream events.
 *
 * Pure: no I/O, no dependencies. Returns null when an event carries no useful
 * user-facing signal. Output is bounded and never serialises whole events, so
 * structured payloads (environment maps, credentials) are not echoed; callers
 * still apply their own redaction.
 */

const MAX_CHARS = 1350;
const OUTPUT_CHARS = 1000;
const TEXT_CHARS = 1200;
const COMMAND_CHARS = 240;

export interface CommandSummary {
  kind: "worker" | "test" | "check" | "commit" | "git" | "run";
  text: string;
  label: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asString(value: unknown): string | null {
  return typeof value === "string" && value.trim() !== "" ? value : null;
}

function clean(text: string): string {
  return text.replace(/\u001b\[[0-9;?]*[ -/]*[@-~]/g, "").replace(/\r\n/g, "\n");
}

function clip(text: string, max: number): string {
  const trimmed = text.trim();
  if (trimmed.length <= max) return trimmed;
  return `${trimmed.slice(0, max - 1).trimEnd()}…`;
}

/** Last `max` characters, starting at a line boundary when one is available. */
function tail(text: string, max: number): string {
  const trimmed = text.trim();
  if (trimmed.length <= max) return trimmed;
  let slice = trimmed.slice(trimmed.length - (max - 1));
  const newline = slice.indexOf("\n");
  if (newline >= 0 && newline < slice.length - 1) slice = slice.slice(newline + 1);
  return `…${slice.replace(/^\s+/, "")}`;
}

function flat(command: string): string {
  return command.replace(/\\\n/g, " ").replace(/\s+/g, " ").trim();
}

/** Drop leading FOO=bar assignments; the command is what matters. */
function stripEnvPrefix(command: string): string {
  let rest = command;
  for (;;) {
    const match = /^[A-Za-z_][A-Za-z0-9_]*=(?:"[^"]*"|'[^']*'|\S+)\s+/.exec(rest);
    if (match === null) return rest;
    rest = rest.slice(match[0].length);
  }
}

function workerLaunch(command: string): { name: string; args: string } | null {
  const match = /(?:^|[\s/])(run-worker\.sh|run-ds\.sh|bin\/ds)(?=\s|$)/.exec(command);
  if (match !== null) {
    const name = match[1] === "bin/ds" ? "ds" : match[1];
    return { name, args: command.slice(match.index + match[0].length).trim() };
  }
  if (/^ds(?=\s|$)/.test(command)) return { name: "ds", args: command.slice(2).trim() };
  return null;
}

/** Absolute paths are noise in a progress line; keep the brief/out basenames. */
function basenames(args: string): string {
  return args
    .split(/\s+/)
    .filter((token) => token !== "")
    .map((token) => (token.includes("/") ? token.slice(token.lastIndexOf("/") + 1) : token))
    .join(" ");
}

function isTestCommand(command: string): boolean {
  return (
    /(?:^|[\s;&|])(?:pnpm|npm|yarn|bun)\s+(?:-\S+\s+)*(?:run\s+)?test(?=[:\s]|$)/.test(command) ||
    /(?:^|[\s;&|])node\s+(?:-\S+\s+)*--test(?=\s|$)/.test(command) ||
    /(?:^|[\s;&|])(?:pytest|vitest|jest)(?=\s|$)/.test(command) ||
    /(?:^|[\s;&|])python[0-9.]*\s+-m\s+pytest(?=\s|$)/.test(command) ||
    /(?:^|[\s;&|])(?:cargo|go)\s+test(?=\s|$)/.test(command)
  );
}

function isCheckCommand(command: string): boolean {
  return (
    /(?:^|[\s;&|])(?:tsc|eslint)(?=\s|$)/.test(command) ||
    /(?:^|[\s;&|])(?:pnpm|npm|yarn|bun)\s+(?:-\S+\s+)*(?:run\s+)?(?:typecheck|lint|check)(?=\s|$)/.test(
      command,
    )
  );
}

function commitMessage(command: string): string | null {
  const match = /git\s+commit\b[^;&|]*?\s-m\s+(?:"([^"]*)"|'([^']*)'|([^\s;&|]+))/.exec(command);
  if (match === null) return null;
  const message = match[1] ?? match[2] ?? match[3] ?? "";
  return message.trim() === "" ? null : message;
}

export function summarizeCommand(raw: string): CommandSummary {
  const command = stripEnvPrefix(flat(clean(raw)));
  const worker = workerLaunch(command);
  if (worker !== null) {
    const args = basenames(worker.args);
    const text = clip(args === "" ? worker.name : `${worker.name} ${args}`, COMMAND_CHARS);
    return { kind: "worker", text, label: `worker: ${text}` };
  }
  if (isTestCommand(command)) {
    const text = clip(command, COMMAND_CHARS);
    return { kind: "test", text, label: `test: ${text}` };
  }
  if (commitMessage(command) !== null || /(?:^|[\s;&|])git\s+commit(?=\s|$)/.test(command)) {
    const message = commitMessage(command);
    const text = clip(message ?? command, COMMAND_CHARS);
    return { kind: "commit", text, label: `commit: ${text}` };
  }
  if (isCheckCommand(command)) {
    const text = clip(command, COMMAND_CHARS);
    return { kind: "check", text, label: `check: ${text}` };
  }
  if (/(?:^|[\s;&|])git\s+\S+/.test(command)) {
    const start = command.search(/git\s+\S+/);
    const text = clip(command.slice(start), COMMAND_CHARS);
    return { kind: "git", text, label: `git: ${text}` };
  }
  const text = clip(command, COMMAND_CHARS);
  return { kind: "run", text, label: `run: ${text}` };
}

function toolHint(input: Record<string, unknown>): string {
  for (const key of ["command", "file_path", "path", "pattern", "query", "url", "description"]) {
    const value = input[key];
    if (typeof value === "string" && value.trim() !== "") return clip(flat(value), 160);
  }
  return "";
}

function describeAssistant(event: Record<string, unknown>): string | null {
  const message = event.message;
  const content = isRecord(message) ? message.content : event.content;
  if (typeof content === "string") {
    return content.trim() === "" ? null : clip(content, TEXT_CHARS);
  }
  if (!Array.isArray(content)) return null;
  const parts: string[] = [];
  for (const block of content) {
    if (!isRecord(block)) continue;
    if (block.type === "text") {
      const text = asString(block.text);
      if (text !== null) parts.push(text.trim());
    } else if (block.type === "tool_use") {
      const name = asString(block.name) ?? "tool";
      const input = isRecord(block.input) ? block.input : {};
      if (name === "Bash" || name === "bash") {
        const command = asString(input.command);
        parts.push(command === null ? "bash" : summarizeCommand(command).label);
      } else {
        const hint = toolHint(input);
        parts.push(hint === "" ? `tool ${name}` : `tool ${name}: ${hint}`);
      }
    }
  }
  if (parts.length === 0) return null;
  return clip(parts.join("\n"), TEXT_CHARS);
}

function errorMessage(event: Record<string, unknown>): string | null {
  const direct = asString(event.message);
  if (direct !== null) return direct;
  const error = event.error;
  if (isRecord(error)) return asString(error.message);
  return asString(error);
}

function describeClaudeResult(event: Record<string, unknown>): string | null {
  const subtype = typeof event.subtype === "string" ? event.subtype : "";
  const failed =
    event.is_error === true || /error|fail|limit/i.test(subtype);
  const result = asString(event.result);
  const error = errorMessage(event);
  const text = result ?? error;
  if (text === null) return null;
  return clip(`${failed ? "error" : "result"}: ${text}`, TEXT_CHARS);
}

function describeClaude(event: Record<string, unknown>): string | null {
  if (event.type === "system" && event.subtype === "init" && typeof event.session_id === "string") return "init session=" + clip(event.session_id, 160);
  if (event.type === "assistant") return describeAssistant(event);
  if (event.type === "result") return describeClaudeResult(event);
  if (event.type === "error") {
    const message = errorMessage(event);
    return message === null ? null : clip(`error: ${message}`, TEXT_CHARS);
  }
  return null;
}

function commandText(item: Record<string, unknown>): string | null {
  const value = item.command;
  if (typeof value === "string") {
    return value.trim() === "" ? null : value;
  }
  if (Array.isArray(value)) {
    const parts = value.filter((part): part is string => typeof part === "string");
    return parts.length === 0 ? null : parts.join(" ");
  }
  return null;
}

function itemText(item: Record<string, unknown>): string | null {
  const direct = asString(item.text);
  if (direct !== null) return direct;
  const summary = item.summary;
  if (Array.isArray(summary)) {
    const parts: string[] = [];
    for (const entry of summary) {
      if (isRecord(entry)) {
        const text = asString(entry.text);
        if (text !== null) parts.push(text);
      }
    }
    if (parts.length > 0) return parts.join("\n");
  }
  const content = item.content;
  if (Array.isArray(content)) {
    const parts: string[] = [];
    for (const entry of content) {
      if (isRecord(entry) && entry.type === "text") {
        const text = asString(entry.text);
        if (text !== null) parts.push(text);
      }
    }
    if (parts.length > 0) return parts.join("\n");
  }
  return null;
}

function commandProgress(
  item: Record<string, unknown>,
  phase: "started" | "completed",
): string | null {
  const command = commandText(item);
  if (command === null) return null;
  const summary = summarizeCommand(command);
  if (phase === "started") return clip(`start ${summary.label}`, MAX_CHARS);

  const rawExit = item.exit_code;
  const exit = typeof rawExit === "number" && Number.isFinite(rawExit) ? rawExit : null;
  const head =
    exit === null
      ? `done ${summary.label}`
      : exit === 0
        ? `done (exit 0) ${summary.label}`
        : `failed (exit ${exit}) ${summary.label}`;

  const rawOutput = typeof item.aggregated_output === "string" ? clean(item.aggregated_output) : "";
  const meaningful =
    summary.kind === "test" || summary.kind === "worker" || summary.kind === "commit";
  const includeOutput = rawOutput.trim() !== "" && (meaningful || (exit !== null && exit !== 0));
  if (!includeOutput) return clip(head, MAX_CHARS);
  return clip(`${head}\n${tail(rawOutput, OUTPUT_CHARS)}`, MAX_CHARS);
}

function describeCodex(event: Record<string, unknown>): string | null {
  if (event.type === "thread.started") {
    const id = asString(event.thread_id);
    return id === null ? null : clip(`session ${id}`, MAX_CHARS);
  }
  if (event.type === "item.started" || event.type === "item.completed") {
    const item = event.item;
    if (!isRecord(item)) return null;
    if (item.type === "command_execution") {
      return commandProgress(item, event.type === "item.started" ? "started" : "completed");
    }
    if (event.type === "item.completed" && (item.type === "agent_message" || item.type === "reasoning")) {
      const text = itemText(item);
      return text === null ? null : clip(text, TEXT_CHARS);
    }
    return null;
  }
  if (event.type === "error") {
    const message = errorMessage(event);
    return message === null ? null : clip(`error: ${message}`, TEXT_CHARS);
  }
  if (event.type === "turn.failed") {
    const message = errorMessage(event);
    return message === null ? null : clip(`failed: ${message}`, TEXT_CHARS);
  }
  return null;
}

/**
 * One terminal line (or short multi-line block) for a Claude/Codex JSONL event.
 * Unknown or noisy events return null so callers can skip them.
 */
export function describeEvent(event: Record<string, unknown>): string | null {
  const codex = describeCodex(event);
  if (codex !== null) return clip(codex, MAX_CHARS);
  const claude = describeClaude(event);
  return claude === null ? null : clip(claude, MAX_CHARS);
}
