import type { LockRow, Registry } from "./registry.ts";

export interface LockHolder extends LockRow {
  alive: boolean;
}

export type AcquireResult =
  | { ok: true; holder: LockHolder; stale?: true }
  | { ok: false; holder: LockHolder };

/** True when the pid exists; EPERM means it exists but is owned by another user. */
export function pidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) {
    return false;
  }
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

const LOCK_COLUMNS = `project_id AS projectId, run_id AS runId, pid, orchestrator, acquired_at AS acquiredAt`;

function readLock(reg: Registry, projectId: string): LockRow | undefined {
  return reg.prepare(`SELECT ${LOCK_COLUMNS} FROM locks WHERE project_id = ?`).get(projectId) as
    | LockRow
    | undefined;
}

function withAlive(row: LockRow): LockHolder {
  return { ...row, alive: pidAlive(row.pid) };
}

export function acquireLock(
  reg: Registry,
  projectId: string,
  runId: string,
  orchestrator: string,
  pid: number = process.pid,
): AcquireResult {
  const acquire = reg.prepare(
    `INSERT INTO locks (project_id, run_id, pid, orchestrator, acquired_at) VALUES (?, ?, ?, ?, ?)`,
  );
  const remove = reg.prepare(`DELETE FROM locks WHERE project_id = ?`);

  return reg.immediate(() => {
    const existing = readLock(reg, projectId);
    let stale: true | undefined;
    if (existing !== undefined) {
      if (pidAlive(existing.pid)) {
        return { ok: false as const, holder: withAlive(existing) };
      }
      remove.run(projectId);
      stale = true;
    }
    const acquiredAt = new Date().toISOString();
    acquire.run(projectId, runId, pid, orchestrator, acquiredAt);
    const holder: LockHolder = { projectId, runId, pid, orchestrator, acquiredAt, alive: true };
    return stale === true
      ? { ok: true as const, holder, stale: true }
      : { ok: true as const, holder };
  });
}

/** Deletes the lock only when it is still owned by `runId`; returns whether a row was removed. */
export function releaseLock(reg: Registry, projectId: string, runId: string): boolean {
  const result = reg
    .prepare(`DELETE FROM locks WHERE project_id = ? AND run_id = ?`)
    .run(projectId, runId);
  return Number(result.changes) > 0;
}

export function lockHolder(reg: Registry, projectId: string): LockHolder | undefined {
  const row = readLock(reg, projectId);
  return row === undefined ? undefined : withAlive(row);
}
