/** Shapes returned by the read-only API (see src/server). Only fields the UI reads. */
export type Src<T> = { available: true; at: string | null; data: T } | { available: false; reason: string };

export interface Project {
  id: string; name: string; path: string; state: string; specHash: string | null; specStatus: string | null;
  blockReason: string | null; createdAt: string; updatedAt: string;
}
export interface Run {
  id: string; orchestrator: string; model: string | null; startedAt: string; endedAt: string | null; endState: string | null;
}
export interface PlanTask {
  id: string; description: string; state: string; components: string[]; requirementIds: string[];
  commits: string[]; evidence: string[];
}
export interface PlanPhase { id: string; description: string; state: string; dependsOn: string[]; tasks: PlanTask[] }
export interface Plan {
  state: string; reviewedThroughLine: number; phases: PlanPhase[]; blockers: string[]; ambiguities: string[];
  requirements: { id: string; description: string }[];
  conditions: { id: string; description: string; requirementIds: string[]; checkIds: string[] }[];
  checks: { id: string; kind: string; command: string }[];
}
export interface Receipt { head: string; planHash: string; at: string; checkIds: string[] }
export interface ProjectDetail {
  project: Project;
  implementation: { status: string; plan: Plan | null; completion: Receipt | null; reason: string | null };
  spec: { hash: string; status: string | null; statusApproved: boolean; testCommand: string | null } | null;
  runs: Run[];
}

export interface AgentAction { kind: string; text: string; at: string | null; status: string | null }
export interface Agent {
  id: string; name: string; model: string | null; provider: string | null; effort: string | null;
  task: { id: string; description: string; state: string } | null;
  liveness: string; status: string; stateLabel: string; startedAt: string | null; lastEventAt: string | null;
  sessionId: string | null; brief: string | null; output: string | null; files: string[]; history: AgentAction[];
  tokens: { input: number | null; output: number | null; cacheRead: number | null } | null;
}
export interface Verification { command: string; passed: boolean; exitCode: number | null; summary: string | null; at: string }
export interface Activity {
  id: string; blockReason: string | null; planIssue: string | null;
  orchestrator: Agent | null; workers: Agent[];
  commits: { hash: string; date: string; subject: string }[];
  verifications: Verification[];
  run: { id: string; orchestrator: string; startedAt: string; endedAt: string | null; endState: string | null; prevRunId: string | null } | null;
}
export interface Command { activity: Activity | null; runs: Run[] }

export interface Attempt {
  id: string; run: string; task: string; domain: string; lane: string; model: string; brief: string | null;
  output: string | null; number: number; started: string; durationMs: number | null; exit: number | null;
  running: boolean; session: string | null; mode: string; rotation: string | null; verificationAtExit: string;
  usage: { fresh: number | null; cached: number | null; output: number | null; modelCalls: number | null; toolCalls: number | null } | null;
}
export interface FileEntry { name: string; size: number; mtime: string }
export interface Execution {
  project: { id: string; name: string; branch: string | null };
  spec: { hash: string; approved: boolean; approvedAt: string | null } | null;
  attempts: Attempt[];
  blocks: { task: string; lane: string; lockName: string; reason: string; run: string; at: string }[];
  live: { pid: number; childPid: number | null; run: string; brief: string; startedAt: string }[];
  briefs: FileEntry[];
  outputs: FileEntry[];
}

export interface Lease {
  name: string; ownership: "live" | "terminated" | "unknown"; pid: number | null; group: number | null;
  identity: string | null; boot: string | null; sameBoot: boolean | null; task: string | null; run: string | null;
  session: string | null; acquiredAt: string | null; heartbeat: string | null; reason: string | null; eligibility: string | null;
}
export interface Locks {
  run: { pid: number; runId: string | null; orchestrator: string; acquiredAt: string } | null;
  leases: Lease[];
  legacy: { name: string; reason: string | null; eligibility: string | null }[];
  recoveries: { name: string; recoveredAt: string; context: string | null; pid: number | null; task: string | null; run: string | null }[];
}

export interface LogSource { id: string; label: string; kind: "events" | "stderr" | "output"; size: number; mtime: string | null }
export interface LogContent { source: string; truncated: boolean; size: number; lines: string[] }

export interface Snapshot { at: string; runningRuns: { id: string; projectId: string; startedAt: string }[] }

export interface NetworkRecords {
  run: string | null;
  tools: { attempt: string; at: string; kind: string; text: string; failed: boolean }[];
  /** Times the orchestrator opened each worker output file. Not timed. */
  reads: Record<string, number>;
  truncated: boolean;
  /** Worker tool calls whose record has no timestamp. */
  untimed: number;
  /** Attempts whose session had more messages than were read. */
  capped: number;
  /** Report reads were counted from only the latest part of a long event log. */
  readsPartial: boolean;
}
