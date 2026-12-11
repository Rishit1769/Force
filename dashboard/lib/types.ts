/**
 * Hand-mirrored response shapes from src/server/api.ts and src/core/collectors/*.
 * Keep this file in sync with that server: it is the dashboard's only contract.
 */

export type Src<T> =
  | { available: true; at: string; stale: boolean; data: T }
  | { available: false; reason: string };

export type ProjectState =
  | "draft"
  | "spec_ready"
  | "running"
  | "awaiting_approval"
  | "blocked"
  | "completed"
  | "failed"
  | "interrupted";

export interface Project {
  id: string;
  name: string;
  path: string;
  state: string;
  specHash: string | null;
  specStatus: string | null;
  scanJson: string | null;
  blockReason: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface Run {
  id: string;
  projectId: string;
  orchestrator: string;
  sessionId: string | null;
  resumedSession: boolean;
  eventsPath: string | null;
  model: string | null;
  effort: string | null;
  pid: number | null;
  promptKind: string | null;
  prevRunId: string | null;
  recoveryId: number | null;
  startedAt: string;
  endedAt: string | null;
  exitCode: number | null;
  endState: string | null;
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

export interface ScopedWorker extends WorkerSession {
  projectId: string | null;
  projectName: string | null;
  home: string;
  mainHome: boolean;
}

export interface SessionToolCall {
  name: string;
  at: string | null;
}

export interface Lane {
  key: string;
  lane: string;
  session: string | null;
  tasks: string | null;
  last: string | null;
  failed: boolean;
  root: string;
  locked: boolean;
}

export interface ProgressRow {
  cells: string[];
}

export interface RunOut {
  name: string;
  exit: number | null;
  mtime: string;
  size: number;
  sessionId: string | null;
}

export interface BriefFile {
  name: string;
  size: number;
  mtime: string;
}

export interface TaskPair {
  brief: BriefFile;
  out: RunOut | null;
}

export interface TaskRow {
  projectId: string;
  projectName: string;
  briefs: Src<BriefFile[]>;
  outs: Src<RunOut[]>;
  pairs: TaskPair[] | null;
}

export interface GitCommit {
  hash: string;
  author: string;
  date: string;
  subject: string;
}

export interface GitActivity {
  branch: string | null;
  log: GitCommit[];
  dirty: string[];
  dirtyCount: number;
  phases: { phase: string; commits: number }[];
}

export interface BinaryVersion {
  name: string;
  version: string | null;
}

export interface StaleLock {
  projectId: string;
  pid: number;
  acquiredAt: string;
}

export interface ProjectHealth {
  id: string;
  name: string;
  execution: "local host";
  staleLocks: StaleLock[];
}

export interface CollectorErrorView {
  source: string;
  message: string;
  at: string;
}

export interface HealthData {
  versions: BinaryVersion[];
  execution: "local host";
  isolation: false;
  mainEnvPresent: boolean;
  forceDbSize: number | null;
  staleLocks: StaleLock[];
  collectorErrors: CollectorErrorView[];
  projects: ProjectHealth[];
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

/** `hermes usage --json` windows are passed through verbatim; fields are best-effort. */
export interface UsageWindow {
  label?: unknown;
  name?: unknown;
  used_percent?: unknown;
  usedPercent?: unknown;
  used_pct?: unknown;
  resets_at?: unknown;
  resetsAt?: unknown;
  [key: string]: unknown;
}

export interface UsageData {
  windows: UsageWindow[];
  fetched_at: string;
}

export interface Transition {
  id: number;
  projectId: string;
  fromState: string | null;
  toState: string | null;
  reason: string | null;
  at: string;
}

export interface LockHolder {
  projectId: string;
  runId: string | null;
  pid: number;
  orchestrator: string;
  acquiredAt: string;
  alive: boolean;
}

export interface RunLogs {
  events: string | null;
  stderr: string | null;
}

export interface SpecView {
  hash: string;
  status: string | null;
  statusApproved: boolean;
  phases: { id: string; goal: string }[];
  acIds: string[];
  testCommand: string | null;
}

export interface CompletionReceipt {
  runId: string;
  specHash: string;
  planHash: string;
  head: string;
  checkIds: string[];
  at: string;
}

export interface ImplementationPlanView {
  status: string;
  reason: string | null;
  completion: CompletionReceipt | null;
  plan: {
    requirements: { id: string; description: string }[];
    conditions: { id: string; requirementIds: string[]; checkIds: string[] }[];
    phases: {
      id: string;
      description: string;
      state: string;
      dependsOn: string[];
      tasks: { id: string; description: string; state: string; commits: string[] }[];
    }[];
    blockers: string[];
    ambiguities: string[];
  } | null;
}

export interface ProjectDetail {
  project: Project;
  spec: SpecView | null;
  implementation: ImplementationPlanView;
  lock: LockHolder | null;
  progress: Src<ProgressRow[]>;
  tasks: Src<TaskPair[]>;
  runs: Run[];
}

export interface RunDetail {
  run: Run;
  transitions: Transition[];
  logs: Src<RunLogs>;
  events: string[];
}

export interface RunEventsPage {
  runId: string;
  after: number;
  lines: string[];
  total: number;
  next: number;
}

export interface Verification {
  id: number;
  projectId: string;
  runId: string | null;
  command: string;
  exitCode: number | null;
  passed: boolean;
  summary: string | null;
  at: string;
}

export interface AcRow {
  id: string;
  requirement: string;
  line: number;
  checkIds: string[];
  evidence: string[];
}

export interface TestsPayload {
  testCommand: string | null;
  verifications: Verification[];
  acs: AcRow[];
  completion: CompletionReceipt | null;
  progress: Src<ProgressRow[]>;
}

export interface UsagePayload {
  quota: Src<UsageData>;
  tokens: Src<TokenTotals>;
}

export interface Blocker {
  id: string;
  name: string;
  path: string;
  state: string;
  blockReason: string | null;
  specStatus: string | null;
  specHash: string | null;
}

export interface OverviewPayload {
  countsByState: Record<string, number>;
  runningRuns: { id: string; projectId: string; startedAt: string }[];
  activeWorkerCount: number;
  usage: Src<UsageData>;
  latestErrors: CollectorErrorView[];
  health: Src<HealthData>;
}

export interface Snapshot {
  at: string;
  projectFilter: string;
  projectStates: { id: string; name: string; state: string; updatedAt: string }[];
  runningRuns: { id: string; projectId: string; startedAt: string }[];
  activeWorkerCount: number;
  latestEvents: { runId: string; lines: string[] }[];
  /** Live agent activity for projects with an open run. Absent on older servers. */
  activity?: ProjectActivity[];
}

// ---- live agent activity (src/server/activity.ts) ----------------------------
export type ActivityKind =
  | "planning" | "reading_spec" | "inspecting" | "writing_brief" | "implementing" | "editing"
  | "testing" | "reviewing" | "waiting_worker" | "correcting" | "committing" | "retrying"
  | "message" | "awaiting_verification" | "failed" | "completed" | "blocked" | "idle" | "unknown";

export interface AgentAction {
  kind: ActivityKind;
  text: string;
  files: string[];
  status: "running" | "ok" | "failed" | null;
  at: string | null;
  launchedBrief?: string;
}

export type Liveness = "initializing" | "active" | "waiting" | "idle" | "stalled" | "disconnected" | "finished";
export type StageName = "assigned" | "investigation" | "implementation" | "testing" | "review" | "commit" | "completed";
export interface AgentStage { name: StageName; done: boolean; evidence: string | null }
export interface AgentTokens {
  input: number | null; output: number | null; cacheRead: number | null;
  reasoning: number | null; modelCalls: number | null; toolCalls: number | null;
}
export interface AgentVerification { command: string; passed: boolean; exitCode: number | null; summary: string | null; at: string }

export interface AgentView {
  id: string;
  role: "orchestrator" | "worker";
  name: string;
  model: string | null;
  provider: string | null;
  effort: string | null;
  effortSource: "configured" | "hermes-argument" | "unknown";
  configuredEffort?: string | null;
  projectId: string;
  projectName: string;
  parentId: string | null;
  childIds: string[];
  phase: { id: string; description: string } | null;
  task: { id: string; description: string; state: string; via: string } | null;
  runningTasks: { id: string; description: string }[];
  objective: string | null;
  state: ActivityKind;
  stateLabel: string;
  current: AgentAction | null;
  lastCompleted: AgentAction | null;
  next: string | null;
  files: string[];
  startedAt: string | null;
  lastEventAt: string | null;
  liveness: Liveness;
  status: string;
  tokens: AgentTokens | null;
  history: AgentAction[];
  stages: AgentStage[] | null;
  exitCode: number | null;
  report: string | null;
  sessionId: string | null;
  brief: string | null;
  output: string | null;
  evidence?: { launches: AgentAction[]; resultAt: string | null };
  endedAt?: string | null;
  verification: AgentVerification[];
}

export interface ProjectActivity {
  id: string;
  name: string;
  path: string;
  state: string;
  blockReason: string | null;
  plan: {
    state: string;
    phases: { id: string; description: string; state: string; dependsOn: string[]; tasks: { id: string; description: string; state: string; commits: number }[] }[];
    currentPhase: { id: string; description: string } | null;
    tasksVerified: number;
    tasksTotal: number;
    requirementsCovered: number;
    requirementsTotal: number;
    blockers: string[];
    ambiguities: string[];
  } | null;
  planIssue: string | null;
  orchestrator: AgentView | null;
  workers: AgentView[];
  commits: { hash: string; date: string; subject: string }[];
  verifications: AgentVerification[];
  run: { id: string; orchestrator: string; startedAt: string; endedAt: string | null; endState: string | null; promptKind: string; prevRunId: string | null } | null;
}

export interface HealthPayload {
  app: string;
  version: string;
  pid: number;
  port: number;
}
