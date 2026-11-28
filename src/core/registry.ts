import { chmodSync, existsSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync, type StatementSync } from "node:sqlite";
import type { CompletionReceipt } from "./plan.ts";
import { forceHome } from "./paths.ts";

export type ProjectState =
  | "initialized"
  | "awaiting_approval"
  | "ready"
  | "running"
  | "verifying"
  | "blocked"
  | "interrupted"
  | "failed"
  | "completed";

export type Orchestrator = "claude" | "codex";
export type PromptKind = "start" | "resume";
export type Severity = "info" | "warn" | "high";

export interface Project {
  id: string;
  name: string;
  path: string;
  state: ProjectState;
  specHash: string | null;
  specStatus: string | null;
  scanJson: string | null;
  blockReason: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface NewProject {
  id: string;
  name: string;
  path: string;
  state?: ProjectState;
  specHash?: string | null;
  specStatus?: string | null;
  scanJson?: string | null;
  blockReason?: string | null;
}

export interface Run {
  id: string;
  projectId: string;
  orchestrator: Orchestrator;
  sessionId: string | null;
  resumedSession: boolean;
  eventsPath: string | null;
  model: string | null;
  effort: string | null;
  pid: number | null;
  promptKind: PromptKind;
  prevRunId: string | null;
  recoveryId: number | null;
  specHash: string | null;
  startedAt: string;
  endedAt: string | null;
  exitCode: number | null;
  endState: string | null;
}

export interface NewRun {
  id: string;
  projectId: string;
  orchestrator: Orchestrator;
  promptKind: PromptKind;
  sessionId?: string | null;
  resumedSession?: boolean;
  eventsPath?: string | null;
  model?: string | null;
  effort?: string | null;
  pid?: number | null;
  prevRunId?: string | null;
  recoveryId?: number | null;
  specHash?: string | null;
  startedAt?: string;
}

export interface RunPatch {
  sessionId?: string | null;
  resumedSession?: boolean;
  eventsPath?: string | null;
  model?: string | null;
  effort?: string | null;
  pid?: number | null;
  endedAt?: string | null;
  exitCode?: number | null;
  endState?: string | null;
}

export interface Approval {
  id: number;
  projectId: string;
  specHash: string;
  approvedBy: string;
  approvedAt: string;
}

export interface SecurityEvent {
  id: number;
  projectId: string | null;
  runId: string | null;
  sessionId: string | null;
  severity: Severity;
  kind: string;
  detail: string;
  at: string;
}

export interface NewSecurityEvent {
  severity: Severity;
  kind: string;
  detail: string;
  projectId?: string | null;
  runId?: string | null;
  sessionId?: string | null;
}

export interface NewGateResult {
  checkName: string;
  ok: boolean;
  runId?: string | null;
  projectId?: string | null;
  detail?: string | null;
}

export interface NewVerification {
  projectId: string;
  command: string;
  passed: boolean;
  runId?: string | null;
  exitCode?: number | null;
  summary?: string | null;
}

export interface NewBackup {
  projectId: string;
  file: string;
  backupPath: string;
}

export interface NewRecovery {
  projectId: string;
  reportJson: string;
}

export interface Runtime {
  projectId: string;
  hermesHome: string;
  configHash: string;
  network: string;
  proxy: string;
  egressAllow: string;
  updatedAt: string;
}

export interface NewRuntime {
  projectId: string;
  hermesHome: string;
  configHash: string;
  network: string;
  proxy: string;
  egressAllow?: string;
}

export interface LockRow {
  projectId: string;
  runId: string | null;
  pid: number;
  orchestrator: string;
  acquiredAt: string;
}

/** Thrown by `setState` when the requested move is not in the state machine. */
export class TransitionError extends Error {
  from: ProjectState;
  to: ProjectState;

  constructor(from: ProjectState, to: ProjectState) {
    super(`Illegal transition: ${from} -> ${to}`);
    this.name = "TransitionError";
    this.from = from;
    this.to = to;
  }
}

export const ALLOWED_TRANSITIONS: Readonly<Record<ProjectState, readonly ProjectState[]>> = {
  initialized: ["awaiting_approval", "ready"],
  awaiting_approval: ["ready", "initialized"],
  ready: ["running", "awaiting_approval"],
  running: ["verifying", "blocked", "interrupted", "failed", "awaiting_approval"],
  verifying: ["completed", "failed", "blocked", "interrupted", "awaiting_approval"],
  blocked: ["running", "awaiting_approval", "ready"],
  interrupted: ["running", "awaiting_approval", "ready"],
  failed: ["running", "awaiting_approval", "ready"],
  completed: ["awaiting_approval", "ready"],
};

const MIGRATIONS: readonly string[] = [
  `
  CREATE TABLE IF NOT EXISTS projects (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    path TEXT NOT NULL UNIQUE,
    state TEXT NOT NULL CHECK(state IN ('initialized','awaiting_approval','ready','running','verifying','blocked','interrupted','failed','completed')),
    spec_hash TEXT,
    spec_status TEXT,
    scan_json TEXT,
    block_reason TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS runs (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES projects(id),
    orchestrator TEXT NOT NULL CHECK(orchestrator IN ('claude','codex')),
    session_id TEXT,
    resumed_session INTEGER NOT NULL DEFAULT 0,
    events_path TEXT,
    model TEXT,
    effort TEXT,
    pid INTEGER,
    prompt_kind TEXT NOT NULL CHECK(prompt_kind IN ('start','resume')),
    prev_run_id TEXT,
    recovery_id INTEGER,
    started_at TEXT NOT NULL,
    ended_at TEXT,
    exit_code INTEGER,
    end_state TEXT
  );
  CREATE INDEX IF NOT EXISTS runs_project ON runs(project_id, started_at);

  CREATE TABLE IF NOT EXISTS locks (
    project_id TEXT PRIMARY KEY REFERENCES projects(id),
    run_id TEXT,
    pid INTEGER NOT NULL,
    orchestrator TEXT NOT NULL,
    acquired_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS transitions (
    id INTEGER PRIMARY KEY,
    project_id TEXT NOT NULL,
    from_state TEXT,
    to_state TEXT NOT NULL,
    reason TEXT,
    at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS approvals (
    id INTEGER PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES projects(id),
    spec_hash TEXT NOT NULL,
    approved_by TEXT NOT NULL,
    approved_at TEXT NOT NULL,
    UNIQUE(project_id, spec_hash)
  );

  CREATE TABLE IF NOT EXISTS verifications (
    id INTEGER PRIMARY KEY,
    project_id TEXT NOT NULL,
    run_id TEXT,
    command TEXT NOT NULL,
    exit_code INTEGER,
    passed INTEGER NOT NULL,
    summary TEXT,
    at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS backups (
    id INTEGER PRIMARY KEY,
    project_id TEXT NOT NULL,
    file TEXT NOT NULL,
    backup_path TEXT NOT NULL,
    at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS recoveries (
    id INTEGER PRIMARY KEY,
    project_id TEXT NOT NULL,
    report_json TEXT NOT NULL,
    at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS security_events (
    id INTEGER PRIMARY KEY,
    project_id TEXT,
    run_id TEXT,
    session_id TEXT,
    severity TEXT NOT NULL CHECK(severity IN ('info','warn','high')),
    kind TEXT NOT NULL,
    detail TEXT NOT NULL,
    at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS sec_project ON security_events(project_id, at);

  CREATE TABLE IF NOT EXISTS runtimes (
    project_id TEXT PRIMARY KEY,
    hermes_home TEXT NOT NULL,
    config_hash TEXT NOT NULL,
    network TEXT NOT NULL,
    proxy TEXT NOT NULL,
    egress_allow TEXT NOT NULL DEFAULT '',
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS gate_results (
    id INTEGER PRIMARY KEY,
    run_id TEXT,
    project_id TEXT,
    check_name TEXT NOT NULL,
    ok INTEGER NOT NULL,
    detail TEXT,
    at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS collector_errors (
    id INTEGER PRIMARY KEY,
    source TEXT NOT NULL,
    message TEXT NOT NULL,
    at TEXT NOT NULL
  );
  `,
  `
  ALTER TABLE runs ADD COLUMN spec_hash TEXT;
  CREATE TABLE completions (
    project_id TEXT NOT NULL REFERENCES projects(id),
    spec_hash TEXT NOT NULL,
    receipt_json TEXT NOT NULL,
    PRIMARY KEY (project_id, spec_hash)
  );
  `,
];

const MAX_COLLECTOR_ERRORS = 500;

const PROJECT_COLUMNS = `
  id, name, path, state,
  spec_hash AS specHash, spec_status AS specStatus, scan_json AS scanJson,
  block_reason AS blockReason, created_at AS createdAt, updated_at AS updatedAt
`;

const RUN_COLUMNS = `
  id, project_id AS projectId, orchestrator, session_id AS sessionId,
  resumed_session AS resumedSession, events_path AS eventsPath, model, effort, pid,
  prompt_kind AS promptKind, prev_run_id AS prevRunId, recovery_id AS recoveryId,
  started_at AS startedAt, ended_at AS endedAt, exit_code AS exitCode, end_state AS endState
`;

interface RunRow extends Omit<Run, "resumedSession"> {
  resumedSession: number;
}

function toRun(row: RunRow): Run {
  return { ...row, resumedSession: row.resumedSession === 1 };
}

function now(): string {
  return new Date().toISOString();
}

function migrate(db: DatabaseSync): void {
  db.exec("BEGIN IMMEDIATE");
  try {
    const row = db.prepare("PRAGMA user_version").get() as { user_version: number };
    const current = Number(row.user_version);
    if (current > MIGRATIONS.length) {
      throw new Error(`Registry schema ${current} is newer than supported ${MIGRATIONS.length}`);
    }
    for (let version = current; version < MIGRATIONS.length; version += 1) {
      db.exec(MIGRATIONS[version]);
      db.exec(`PRAGMA user_version = ${version + 1}`);
    }
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

export class Registry {
  db: DatabaseSync;
  file: string;

  constructor(db: DatabaseSync, file: string) {
    this.db = db;
    this.file = file;
  }

  /** Low-level access for `lock.ts` and read-only queries; prefer the typed methods. */
  prepare(sql: string): StatementSync {
    return this.db.prepare(sql);
  }

  /** Low-level access for explicit `BEGIN IMMEDIATE` transactions. */
  exec(sql: string): void {
    this.db.exec(sql);
  }

  /** Run `fn` inside a `BEGIN IMMEDIATE` transaction, committing or rolling back. */
  immediate<T>(fn: () => T): T {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const result = fn();
      this.db.exec("COMMIT");
      return result;
    } catch (error) {
      try {
        this.db.exec("ROLLBACK");
      } catch {
        // Already rolled back by SQLite.
      }
      throw error;
    }
  }

  upsertProject(project: NewProject): Project {
    const at = now();
    this.prepare(
      `INSERT INTO projects (id, name, path, state, spec_hash, spec_status, scan_json, block_reason, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         name = excluded.name,
         path = excluded.path,
         spec_hash = excluded.spec_hash,
         spec_status = excluded.spec_status,
         scan_json = excluded.scan_json,
         updated_at = excluded.updated_at`,
    ).run(
      project.id,
      project.name,
      project.path,
      project.state ?? "initialized",
      project.specHash ?? null,
      project.specStatus ?? null,
      project.scanJson ?? null,
      project.blockReason ?? null,
      at,
      at,
    );
    const stored = this.getProject(project.id);
    if (stored === undefined) {
      throw new Error(`Project not stored: ${project.id}`);
    }
    return stored;
  }

  getProject(id: string): Project | undefined {
    return this.prepare(`SELECT ${PROJECT_COLUMNS} FROM projects WHERE id = ?`).get(id) as
      | Project
      | undefined;
  }

  getProjectByPath(path: string): Project | undefined {
    return this.prepare(`SELECT ${PROJECT_COLUMNS} FROM projects WHERE path = ?`).get(path) as
      | Project
      | undefined;
  }

  listProjects(): Project[] {
    return this.prepare(`SELECT ${PROJECT_COLUMNS} FROM projects ORDER BY name, id`).all() as Project[];
  }

  setState(id: string, to: ProjectState, reason?: string | null): Project {
    return this.immediate(() => this.applyState(id, to, reason));
  }

  private applyState(id: string, to: ProjectState, reason?: string | null): Project {
    const row = this.prepare("SELECT state FROM projects WHERE id = ?").get(id) as
      | { state: ProjectState }
      | undefined;
    if (row === undefined) {
      throw new Error(`Unknown project: ${id}`);
    }
    const from = row.state;
    if (from === to) {
      const current = this.getProject(id);
      if (current === undefined) {
        throw new Error(`Unknown project: ${id}`);
      }
      return current;
    }
    const allowed = ALLOWED_TRANSITIONS[from] ?? [];
    if (!allowed.includes(to)) {
      throw new TransitionError(from, to);
    }
    const at = now();
    this.prepare(
      `UPDATE projects SET state = ?, block_reason = ?, updated_at = ? WHERE id = ?`,
    ).run(to, to === "blocked" ? (reason ?? null) : null, at, id);
    this.prepare(
      `INSERT INTO transitions (project_id, from_state, to_state, reason, at) VALUES (?, ?, ?, ?, ?)`,
    ).run(id, from, to, reason ?? null, at);
    const updated = this.getProject(id);
    if (updated === undefined) {
      throw new Error(`Unknown project: ${id}`);
    }
    return updated;
  }

  recordApproval(projectId: string, specHash: string, approvedBy: string): void {
    this.prepare(
      `INSERT INTO approvals (project_id, spec_hash, approved_by, approved_at)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(project_id, spec_hash) DO NOTHING`,
    ).run(projectId, specHash, approvedBy, now());
  }

  getApproval(projectId: string, specHash: string): Approval | undefined {
    return this.prepare(
      `SELECT id, project_id AS projectId, spec_hash AS specHash,
              approved_by AS approvedBy, approved_at AS approvedAt
       FROM approvals WHERE project_id = ? AND spec_hash = ?`,
    ).get(projectId, specHash) as Approval | undefined;
  }

  insertRun(run: NewRun): Run {
    this.prepare(
      `INSERT INTO runs (id, project_id, orchestrator, session_id, resumed_session, events_path,
                         model, effort, pid, prompt_kind, prev_run_id, recovery_id, spec_hash, started_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      run.id,
      run.projectId,
      run.orchestrator,
      run.sessionId ?? null,
      run.resumedSession === true ? 1 : 0,
      run.eventsPath ?? null,
      run.model ?? null,
      run.effort ?? null,
      run.pid ?? null,
      run.promptKind,
      run.prevRunId ?? null,
      run.recoveryId ?? null,
      run.specHash ?? null,
      run.startedAt ?? now(),
    );
    const stored = this.getRun(run.id);
    if (stored === undefined) {
      throw new Error(`Run not stored: ${run.id}`);
    }
    return stored;
  }

  private runColumns(): string {
    const version = (this.prepare("PRAGMA user_version").get() as { user_version: number }).user_version;
    return RUN_COLUMNS + (version >= 2 ? ", spec_hash AS specHash" : ", NULL AS specHash");
  }

  getRun(id: string): Run | undefined {
    const row = this.prepare(`SELECT ${this.runColumns()} FROM runs WHERE id = ?`).get(id) as
      | RunRow
      | undefined;
    return row === undefined ? undefined : toRun(row);
  }

  updateRun(id: string, patch: RunPatch): Run | undefined {
    const assignments: string[] = [];
    const values: (string | number | null)[] = [];
    const columns: ReadonlyArray<[keyof RunPatch, string]> = [
      ["sessionId", "session_id"],
      ["resumedSession", "resumed_session"],
      ["eventsPath", "events_path"],
      ["model", "model"],
      ["effort", "effort"],
      ["pid", "pid"],
      ["endedAt", "ended_at"],
      ["exitCode", "exit_code"],
      ["endState", "end_state"],
    ];
    for (const [key, column] of columns) {
      const value = patch[key];
      if (value === undefined) continue;
      assignments.push(`${column} = ?`);
      values.push(key === "resumedSession" ? (value === true ? 1 : 0) : (value as string | number | null));
    }
    if (assignments.length > 0) {
      this.prepare(`UPDATE runs SET ${assignments.join(", ")} WHERE id = ?`).run(...values, id);
    }
    return this.getRun(id);
  }

  latestRun(projectId: string): Run | undefined {
    const row = this.prepare(
      `SELECT ${this.runColumns()} FROM runs WHERE project_id = ?
       ORDER BY started_at DESC, id DESC LIMIT 1`,
    ).get(projectId) as RunRow | undefined;
    return row === undefined ? undefined : toRun(row);
  }

  listRuns(projectId: string, limit = 20): Run[] {
    const rows = this.prepare(
      `SELECT ${this.runColumns()} FROM runs WHERE project_id = ?
       ORDER BY started_at DESC, id DESC LIMIT ?`,
    ).all(projectId, limit) as RunRow[];
    return rows.map(toRun);
  }

  addSecurityEvent(event: NewSecurityEvent): void {
    this.prepare(
      `INSERT INTO security_events (project_id, run_id, session_id, severity, kind, detail, at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      event.projectId ?? null,
      event.runId ?? null,
      event.sessionId ?? null,
      event.severity,
      event.kind,
      event.detail,
      now(),
    );
  }

  listSecurityEvents(options: { projectId?: string | null; limit?: number } = {}): SecurityEvent[] {
    const limit = options.limit ?? 50;
    const select = `SELECT id, project_id AS projectId, run_id AS runId, session_id AS sessionId,
                           severity, kind, detail, at
                    FROM security_events`;
    if (options.projectId !== undefined && options.projectId !== null) {
      return this.prepare(
        `${select} WHERE project_id = ? ORDER BY at DESC, id DESC LIMIT ?`,
      ).all(options.projectId, limit) as SecurityEvent[];
    }
    return this.prepare(`${select} ORDER BY at DESC, id DESC LIMIT ?`).all(limit) as SecurityEvent[];
  }

  addGateResult(result: NewGateResult): void {
    this.prepare(
      `INSERT INTO gate_results (run_id, project_id, check_name, ok, detail, at)
       VALUES (?, ?, ?, ?, ?, ?)`,
    ).run(
      result.runId ?? null,
      result.projectId ?? null,
      result.checkName,
      result.ok ? 1 : 0,
      result.detail ?? null,
      now(),
    );
  }

  getCompletion(projectId: string, specHash: string): CompletionReceipt | null {
    // An already running dashboard may read a registry from before the migration.
    if (this.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'completions'").get() === undefined) return null;
    const row = this.prepare("SELECT receipt_json FROM completions WHERE project_id = ? AND spec_hash = ?")
      .get(projectId, specHash) as { receipt_json: string } | undefined;
    return row === undefined ? null : JSON.parse(row.receipt_json) as CompletionReceipt;
  }

  recordCompletion(projectId: string, receipt: CompletionReceipt): void {
    this.immediate(() => {
      this.prepare(`INSERT INTO completions (project_id, spec_hash, receipt_json) VALUES (?, ?, ?)
        ON CONFLICT(project_id, spec_hash) DO UPDATE SET receipt_json = excluded.receipt_json`)
        .run(projectId, receipt.specHash, JSON.stringify(receipt));
      this.applyState(projectId, "completed", "Independent plan verification passed");
      this.updateRun(receipt.runId, { endState: "completed", endedAt: receipt.at });
    });
  }

  addVerification(verification: NewVerification): void {
    this.prepare(
      `INSERT INTO verifications (project_id, run_id, command, exit_code, passed, summary, at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      verification.projectId,
      verification.runId ?? null,
      verification.command,
      verification.exitCode ?? null,
      verification.passed ? 1 : 0,
      verification.summary ?? null,
      now(),
    );
  }

  addBackup(backup: NewBackup): void {
    this.prepare(
      `INSERT INTO backups (project_id, file, backup_path, at) VALUES (?, ?, ?, ?)`,
    ).run(backup.projectId, backup.file, backup.backupPath, now());
  }

  addRecovery(recovery: NewRecovery): void {
    this.prepare(`INSERT INTO recoveries (project_id, report_json, at) VALUES (?, ?, ?)`).run(
      recovery.projectId,
      recovery.reportJson,
      now(),
    );
  }

  upsertRuntime(runtime: NewRuntime): Runtime {
    const at = now();
    this.prepare(
      `INSERT INTO runtimes (project_id, hermes_home, config_hash, network, proxy, egress_allow, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(project_id) DO UPDATE SET
         hermes_home = excluded.hermes_home,
         config_hash = excluded.config_hash,
         network = excluded.network,
         proxy = excluded.proxy,
         egress_allow = excluded.egress_allow,
         updated_at = excluded.updated_at`,
    ).run(
      runtime.projectId,
      runtime.hermesHome,
      runtime.configHash,
      runtime.network,
      runtime.proxy,
      runtime.egressAllow ?? "",
      at,
    );
    const stored = this.getRuntime(runtime.projectId);
    if (stored === undefined) {
      throw new Error(`Runtime not stored: ${runtime.projectId}`);
    }
    return stored;
  }

  getRuntime(projectId: string): Runtime | undefined {
    return this.prepare(
      `SELECT project_id AS projectId, hermes_home AS hermesHome, config_hash AS configHash,
              network, proxy, egress_allow AS egressAllow, updated_at AS updatedAt
       FROM runtimes WHERE project_id = ?`,
    ).get(projectId) as Runtime | undefined;
  }

  addCollectorError(source: string, message: string): void {
    this.immediate(() => {
      this.prepare(`INSERT INTO collector_errors (source, message, at) VALUES (?, ?, ?)`).run(
        source,
        message,
        now(),
      );
      this.prepare(
        `DELETE FROM collector_errors
         WHERE id NOT IN (SELECT id FROM collector_errors ORDER BY id DESC LIMIT ?)`,
      ).run(MAX_COLLECTOR_ERRORS);
    });
  }

  close(): void {
    this.db.close();
  }
}

export function openRegistry(file: string = join(forceHome(), "force.db")): Registry {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(file);
  db.exec("PRAGMA busy_timeout=3000");
  db.exec("PRAGMA journal_mode=WAL");
  db.exec("PRAGMA foreign_keys=ON");
  migrate(db);
  chmodSync(file, 0o600);
  return new Registry(db, file);
}

/** Read-only handle for the dashboard: no migrations, no writes, no chmod. */
export function openRegistryReadOnly(file: string = join(forceHome(), "force.db")): Registry {
  if (!existsSync(file)) {
    throw new Error(`Registry does not exist: ${file}`);
  }
  const db = new DatabaseSync(file, { readOnly: true });
  db.exec("PRAGMA busy_timeout=3000");
  return new Registry(db, file);
}
