import { createHash } from "node:crypto";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { readFileInside, writeFileInside } from "./safefs.ts";

export const hashText = (text: string) => createHash("sha256").update(text).digest("hex");
export const MAX_TASKS = 4;
export const MAX_IDLE_MS = 6 * 60 * 60 * 1000;
export const MAX_CONTEXT = 120_000;
export const MAX_PRIMER = 6000;
export const MODEL = "deepseek-v4.1-flash";
export const REASONING = "low";
export function workerReasoning(env: NodeJS.ProcessEnv): string {
  return env.DS_REASONING || REASONING;
}
export const PROVIDER = "opencode-go";
export const TOOLSETS = "terminal,file,code_execution,todo";
/** Web and browser tools reach untrusted content and the network, so they are opt-in. */
export function workerToolsets(webTools: boolean): string {
  return webTools ? "terminal,file,code_execution,web,browser,todo" : TOOLSETS;
}

export interface Assignment { task: string; domain: string; lane: string; exception: boolean }
export function validDomain(domain: string): boolean {
  return /^(?=.{3,48}$)[a-z][a-z0-9]*(?:-[a-z][a-z0-9]*)*$/.test(domain)
    && !/\d{4,}|(?:^|-)p\d+(?:-|$)|task\d/i.test(domain);
}

export function assignment(brief: string): Assignment {
  const fields = new Map<string, string>();
  for (const line of brief.split(/\r?\n/, 24)) {
    if (/^\s*#/.test(line)) break;
    const match = /^FORCE-(Task|Domain|Lane-Slot|Parallel-Reason):\s*(\S.*?)\s*$/.exec(line);
    if (!match) continue;
    if (fields.has(match[1])) throw new Error("Duplicate FORCE worker metadata: " + match[1]);
    fields.set(match[1], match[2]);
  }
  const task = fields.get("Task") ?? "";
  const domain = fields.get("Domain") ?? "";
  const slot = fields.get("Lane-Slot");
  if (!/^[a-z0-9][a-z0-9_.-]{0,79}$/i.test(task) || !validDomain(domain) || task.toLowerCase() === domain) {
    throw new Error("Begin the brief with FORCE-Task: <active plan task ID> and FORCE-Domain: <stable domain slug>.");
  }
  if (slot !== undefined && (!/^[2-8]$/.test(slot) || !fields.get("Parallel-Reason"))) {
    throw new Error("A parallel lane requires FORCE-Lane-Slot: 2–8 and FORCE-Parallel-Reason.");
  }
  return { task: task.toUpperCase(), domain, lane: slot ? domain + "--" + slot : domain, exception: slot !== undefined };
}

/** The task body sent to Hermes, without the FORCE routing headers. */
export function workerTaskBody(brief: string): string {
  return brief.trimStart().replace(/^(?:FORCE-(?:Task|Domain|Lane-Slot|Parallel-Reason):[^\r\n]*[\r\n]+)+/, "").trim();
}

export interface LaneState {
  session: string | null;
  tasks: number;
  last: number;
  failed: boolean;
  fingerprint: string;
  witness?: string | null;
  primerRevision?: number;
}

export type Rotation = "new lane" | "previous task failed or was interrupted" | "context changed" |
  "task limit" | "idle limit" | "context limit" | "session unavailable" | "context size unavailable";

export function rotation(state: LaneState | null, fingerprint: string, now: number,
  session: { anchor: number | null } | null): Rotation | null {
  if (!state) return "new lane";
  if (state.failed) return "previous task failed or was interrupted";
  if (state.fingerprint !== fingerprint) return "context changed";
  if (state.tasks >= MAX_TASKS) return "task limit";
  if (now - state.last > MAX_IDLE_MS) return "idle limit";
  if (!state.session || !session) return "session unavailable";
  if (session.anchor === null) return "context size unavailable";
  if (session.anchor > MAX_CONTEXT) return "context limit";
  return null;
}

export function laneRoot(home: string, project: string): string {
  if (!/^[a-f0-9]{12}$/.test(project)) throw new Error("Invalid FORCE project ID.");
  return join(home, "domain-workers", project);
}

export function readRecord<T>(root: string, name: string): T | null {
  try {
    const text = readFileInside(root, name, 32 * 1024);
    return text ? JSON.parse(text) as T : null;
  } catch { return null; }
}

export function writeRecord(root: string, name: string, value: unknown): void {
  writeFileInside(root, name, JSON.stringify(value) + "\n", 0o600);
}

export { acquireLane } from "./workerLock.ts";

export interface WorkerBlock {
  task: string;
  lane: string;
  lockName: string;
  reason: string;
  run: string;
  at: string;
}

export function workerBlock(root: string, specHash: string, task: string): WorkerBlock | null {
  return readRecord<WorkerBlock>(root, join("blocked", specHash, task.toUpperCase() + ".json"));
}

export function recordWorkerBlock(root: string, specHash: string, block: WorkerBlock): void {
  writeRecord(root, join("blocked", specHash, block.task + ".json"), block);
}

export interface Primer { specHash: string; revision: number; text: string; verifiedTask: string | null }
export function primerPath(specHash: string, domain: string): string {
  if (!/^[a-f0-9]{64}$/.test(specHash) || !validDomain(domain)) throw new Error("Invalid primer scope.");
  return join("primers", specHash, domain + ".json");
}

export function savePrimer(root: string, specHash: string, domain: string, text: string, verifiedTask: string | null): Primer {
  const name = primerPath(specHash, domain);
  if (!text.trim() || Buffer.byteLength(text) > MAX_PRIMER) throw new Error("Primer must be concise (1–6000 UTF-8 bytes).");
  const previous = readRecord<Primer>(root, name);
  if (previous?.text === text) return previous;
  const primer = { specHash, revision: (previous?.revision ?? 0) + 1, text, verifiedTask };
  writeRecord(root, name.replace(/\.json$/, "." + primer.revision + ".json"), primer);
  writeRecord(root, name, primer);
  return primer;
}

export interface Usage {
  fresh: number | null;
  cached: number | null;
  written: number | null;
  output: number | null;
  reasoning: number | null;
  modelCalls: number | null;
  toolCalls: number | null;
  allowance: number | null;
  promptTokens?: number;
}

export interface WorkerTaskRecord {
  id: string;
  project: string;
  specHash: string;
  run: string;
  task: string;
  domain: string;
  lane: string;
  model: string;
  brief?: string;
  hermesEffort?: string;
  started: string;
  durationMs: number | null;
  session: string | null;
  mode: "fresh" | "resumed" | "unconfirmed";
  rotation: string | null;
  exit: number | null;
  verificationAtExit: "worker failed" | "pending orchestrator review" | "no exit recorded";
  contextBefore: number | null;
  contextAfter: number | null;
  first: Usage | null;
  usage: Usage | null;
  prompt: { stableHash: string; stableBytes: number; submittedHash: string; submittedBytes: number;
    systemHash: string | null; systemBytes: number | null; toolsHash: string | null; toolsBytes: number | null };
}

export function recordTask(root: string, record: WorkerTaskRecord): void {
  writeRecord(root, join("tasks", record.started.replace(/[^\d]/g, "") + "-" + record.id + ".json"), record);
}

export function taskRecords(root: string, max = 500): WorkerTaskRecord[] {
  try {
    return readdirSync(join(root, "tasks")).filter(name => /^\d+-[a-f0-9-]+\.json$/.test(name))
      .sort().slice(-max).reverse().flatMap(name => {
        const item = readRecord<WorkerTaskRecord>(root, join("tasks", name));
        return item ? [item] : [];
      });
  } catch { return []; }
}
