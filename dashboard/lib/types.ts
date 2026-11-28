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

export interface GatewayView {
  present: boolean;
  state: string | null;
}

export interface ProxyInfo {
  running: boolean;
  readOnly: boolean;
  capDropAll: boolean;
  networks: string[];
  aliases: string[];
  allowConnect: string[];
}

export interface StaleLock {
  projectId: string;
  pid: number;
  acquiredAt: string;
}

export interface ProjectHealth {
  id: string;
  name: string;
  network: { exists: boolean; internal: boolean } | null;
  proxy: ProxyInfo | null;
  gateway: GatewayView;
  staleLocks: StaleLock[];
}

export interface CollectorErrorView {
  source: string;
  message: string;
  at: string;
}

export interface HealthData {
  versions: BinaryVersion[];
  docker: { daemon: boolean; workerImage: boolean };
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

export interface SecurityEvent {
  id: number;
  projectId: string | null;
  runId: string | null;
  sessionId: string | null;
  severity: string;
  kind: string;
  detail: string;
  at: string;
}

export interface GateResult {
  id: number;
  runId: string | null;
  projectId: string | null;
  checkName: string;
  ok: boolean | number;
  detail: string | null;
  at: string;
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
  gateResults: GateResult[];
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

export interface SecurityPayload {
  events: SecurityEvent[];
  gateResults: GateResult[];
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
}

export interface HealthPayload {
  app: string;
  version: string;
  pid: number;
  port: number;
}
