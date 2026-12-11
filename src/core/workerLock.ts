import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { lstatSync, mkdirSync, readFileSync, readdirSync, renameSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { legacyLockDirectory } from "./workerProtocol.ts";

interface Owner {
  token: string;
  boot: string;
  pid: number;
  identity: string;
  run: string | null;
  task: string | null;
  acquiredAt: number;
  heartbeat: number;
  group: number | null;
  session: string | null;
}

let boot: string | undefined;
function bootIdentity(): string {
  return boot ??= process.platform === "linux"
    ? readFileSync("/proc/sys/kernel/random/boot_id", "utf8").trim()
    : execFileSync("/usr/sbin/sysctl", ["-n", "kern.boottime"], { encoding: "utf8", timeout: 2000 }).split("}")[0].trim();
}

export function processIdentity(pid: number): string | null {
  try {
    if (process.platform === "linux") {
      const stat = readFileSync("/proc/" + pid + "/stat", "utf8");
      const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
      if (fields[0] === "Z") return null;
      if (!/^\d+$/.test(fields[19] ?? "")) throw new Error("Unusable process identity");
      return fields[19];
    }
    const output = execFileSync("/bin/ps", ["-p", String(pid), "-o", "state=,lstart="], {
      encoding: "utf8", timeout: 2000, env: { ...process.env, LC_ALL: "C", TZ: "UTC" }, stdio: ["ignore", "pipe", "pipe"],
    }).trim();
    const match = /^(\S+)\s+(.+)$/.exec(output);
    if (!match) throw new Error("Unusable process identity");
    return match[1].startsWith("Z") ? null : match[2];
  } catch (error) {
    // Distinguish a vanished process from a failed identity probe.
    if (!exists(pid)) return null;
    throw error;
  }
}

function exists(pid: number): boolean {
  try { process.kill(pid, 0); return true; }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ESRCH") return false;
    if ((error as NodeJS.ErrnoException).code === "EPERM") return true;
    throw error;
  }
}

function groupAlive(group: number): boolean {
  if (!exists(-group)) return false;
  const rows = execFileSync("/bin/ps", ["-axo", "pgid=,state="], {
    encoding: "utf8", timeout: 2000, maxBuffer: 8 * 1024 * 1024,
  });
  const states = rows.split("\n").flatMap(line => {
    const [id, state] = line.trim().split(/\s+/);
    return Number(id) === group && state ? [state] : [];
  });
  return states.length ? states.some(state => !state.startsWith("Z")) : exists(-group);
}

function assess(raw: string) {
  let metadata: LockInspection["owner"] = null;
  try {
    const owner = JSON.parse(raw) as Owner;
    if (typeof owner.token !== "string" || typeof owner.boot !== "string" ||
      !Number.isSafeInteger(owner.pid) || owner.pid <= 1 || typeof owner.identity !== "string" || !owner.identity || !owner.boot ||
      !(owner.group === null || (Number.isSafeInteger(owner.group) && owner.group > 1))) return { ownership: "unknown" as const, owner: null };
    metadata = { pid: owner.pid, group: owner.group,
      task: typeof owner.task === "string" ? owner.task : null,
      run: typeof owner.run === "string" ? owner.run : null };
    const live = owner.boot === bootIdentity() &&
      ((owner.group !== null && groupAlive(owner.group)) || processIdentity(owner.pid) === owner.identity);
    return { ownership: live ? "live" as const : "terminated" as const, owner: metadata };
  } catch { return { ownership: "unknown" as const, owner: metadata }; }
}

function database(root: string): DatabaseSync {
  mkdirSync(root, { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(join(root, "worker-locks.sqlite"), { enableForeignKeyConstraints: true });
  db.exec(`PRAGMA busy_timeout = 5000;
    CREATE TABLE IF NOT EXISTS leases (name TEXT PRIMARY KEY, owner TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS recoveries (name TEXT, owner TEXT, recovered_at TEXT, context TEXT);`);
  return db;
}

function transaction<T>(root: string, fn: (db: DatabaseSync) => T): T {
  const db = database(root);
  try {
    db.exec("BEGIN IMMEDIATE");
    const result = fn(db);
    db.exec("COMMIT");
    return result;
  } finally { db.close(); }
}

function legacyPath(root: string, name: string): string | null {
  if (!/^[a-z0-9-]+$/.test(name)) throw new Error("Invalid worker lock name.");
  const path = join(legacyLockDirectory(root), name);
  try { lstatSync(path); return path; }
  catch (error) {
    if (["ENOENT", "ENOTDIR"].includes((error as NodeJS.ErrnoException).code ?? "")) return null;
    throw error;
  }
}

function emptyLegacyDirectory(path: string): boolean | null {
  try { return lstatSync(path).isDirectory() && readdirSync(path).length === 0; }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

export function legacyLockNames(root: string): string[] {
  try { return readdirSync(legacyLockDirectory(root)).filter(name => /^[a-z0-9-]+$/.test(name)); }
  catch (error) {
    if (["ENOENT", "ENOTDIR"].includes((error as NodeJS.ErrnoException).code ?? "")) return [];
    throw error;
  }
}

function read(db: DatabaseSync, name: string): string | undefined {
  return (db.prepare("SELECT owner FROM leases WHERE name = ?").get(name) as { owner: string } | undefined)?.owner;
}

function archive(db: DatabaseSync, name: string, owner: string, context: string | null): void {
  db.prepare("INSERT INTO recoveries VALUES (?, ?, ?, ?)").run(name, owner, new Date().toISOString(), context);
  db.prepare("DELETE FROM leases WHERE name = ?").run(name);
}

export type Lease = (() => void) & { update: (patch: { group?: number | null; session?: string | null }) => void };

export function acquireLane(root: string, name: string, task: string | null = null): Lease {
  const identity = processIdentity(process.pid);
  if (!identity) throw new Error("Cannot identify FORCE worker process.");
  const now = Date.now();
  const owner: Owner = { token: randomUUID(), boot: bootIdentity(), pid: process.pid, identity,
    run: process.env.FORCE_RUN_ID ?? null, task, acquiredAt: now, heartbeat: now, group: null, session: null };
  transaction(root, db => {
    const existing = read(db, name);
    const legacy = legacyPath(root, name);
    const current = existing === undefined ? undefined : assess(existing);
    if (legacy || (current && current.ownership !== "terminated")) {
      throw new WorkerLockBlocked(name, legacy ? "legacy directory present" :
        current?.ownership === "live" ? "live worker or child process group" : "ownership unproven");
    }
    if (existing !== undefined) archive(db, name, existing, null);
    db.prepare("INSERT INTO leases VALUES (?, ?)").run(name, JSON.stringify(owner));
  });
  let released = false;
  const update = (patch: { group?: number | null; session?: string | null }) => {
    if (released) return;
    const next = { ...owner, ...patch, heartbeat: Date.now() };
    transaction(root, db => {
      const changes = db.prepare("UPDATE leases SET owner = ? WHERE name = ? AND owner = ?")
        .run(JSON.stringify(next), name, JSON.stringify(owner)).changes;
      if (!changes) throw new Error("Worker lock ownership changed.");
    });
    Object.assign(owner, next);
  };
  const timer = setInterval(() => {
    try { update({}); } catch { /* heartbeat is diagnostic; ownership uses kernel process identity */ }
  }, 15000);
  timer.unref();
  return Object.assign(() => {
    clearInterval(timer);
    released = true;
    if (owner.group !== null && groupAlive(owner.group)) return;
    transaction(root, db => {
      db.prepare("DELETE FROM leases WHERE name = ? AND owner = ?").run(name, JSON.stringify(owner));
    });
  }, { update });
}

export class WorkerLockBlocked extends Error {
  readonly lockName: string;
  readonly reason: string;

  constructor(lockName: string, reason: string) {
    super("Lane " + lockName + " is busy (" + reason + "). Use force recover-worker to inspect its lock.");
    this.lockName = lockName;
    this.reason = reason;
  }
}

export const WORKER_LOCK_BLOCKED_EXIT = 75;

export interface LockInspection {
  name: string;
  path?: string;
  archivePath?: string;
  state: string;
  source: string | null;
  ownership: string | null;
  owner: { pid: number; group: number | null; task: string | null; run: string | null } | null;
  reason: string | null;
  eligibility: string | null;
}

function currentVerdict(ownership: "live" | "terminated" | "unknown"): { reason: string; eligibility: string } {
  return ownership === "terminated" ? { reason: "recorded owner and child group are gone", eligibility: "eligible during active runs" }
    : { reason: ownership === "live" ? "live worker or child process group" : "ownership unproven", eligibility: "ineligible" };
}

function inspectLocks(root: string, names: string[], apply: boolean, legacyQuiesced: boolean, context: string, includeCurrent: boolean) {
  const inspect = (db: DatabaseSync | null) => {
    const currentNames = includeCurrent && db ? db.prepare("SELECT name FROM leases").all() as { name: string }[] : [];
    return [...new Set([...names, ...currentNames.map(row => row.name)])].flatMap<LockInspection>(name => {
      const path = legacyPath(root, name);
      const emptyDirectory = path ? emptyLegacyDirectory(path) : null;
      const raw = db ? read(db, name) : undefined;
      if (emptyDirectory === null && raw === undefined) return [{ name, state: "unlocked", source: null,
        ownership: null, owner: null, reason: null, eligibility: null }];
      const current = raw === undefined ? null : assess(raw);
      const results: LockInspection[] = [];
      if (path && emptyDirectory !== null) {
        // A live or unproven current lease also prevents archiving a legacy entry.
        const eligible = emptyDirectory && (!current || current.ownership === "terminated");
        const recoverable = eligible && legacyQuiesced;
        let archivePath: string | undefined;
        if (apply && recoverable) {
          // The atomic rename is itself the archival record. It needs no SQLite
          // write to survive interruption between rename and transaction commit.
          const dir = join(root, "recovered-locks");
          mkdirSync(dir, { recursive: true, mode: 0o700 });
          archivePath = join(dir, name + "." + Date.now() + "." + randomUUID());
          renameSync(path, archivePath);
        }
        results.push({ name, path, archivePath, source: "legacy", ownership: "unknown", owner: null,
          reason: !emptyDirectory ? "legacy entry is not an empty directory" :
            !eligible ? "current lease is live or ownership is unproven" : "legacy directory has no owner metadata",
          eligibility: eligible ? "requires verified quiescence" : "ineligible",
          state: recoverable ? apply ? "recovered" : "recoverable legacy lock" : "legacy lock requires maintainer review" });
      }
      if (current && raw !== undefined) {
        const recoverable = current.ownership === "terminated";
        if (recoverable && apply) archive(db!, name, raw, context);
        results.push({ name, source: "current", ...current, ...currentVerdict(current.ownership),
          state: recoverable ? apply ? "recovered" : "recoverable" : "active or ownership unproven" });
      }
      return results;
    });
  };
  if (apply) return transaction(root, inspect);
  let db: DatabaseSync | null = null;
  try {
    try { lstatSync(join(root, "worker-locks.sqlite")); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return inspect(null);
      throw error;
    }
    db = new DatabaseSync(join(root, "worker-locks.sqlite"), { readOnly: true });
    db.exec("PRAGMA busy_timeout = 5000");
    // The database file can be visible before its first transaction initializes it.
    if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'leases'").get()) return inspect(null);
    return inspect(db);
  } finally { db?.close(); }
}


export function recoverWorkerLocks(root: string, names: string[], apply: boolean, legacyQuiesced: boolean, context: string) {
  return inspectLocks(root, names, apply, legacyQuiesced, context, false);
}

export function projectWorkerLocks(root: string) {
  return inspectLocks(root, legacyLockNames(root), false, false, "", true).filter(lock => lock.state !== "unlocked");
}

export interface LeaseDetail {
  name: string;
  ownership: "live" | "terminated" | "unknown";
  pid: number | null;
  group: number | null;
  identity: string | null;
  boot: string | null;
  sameBoot: boolean | null;
  task: string | null;
  run: string | null;
  session: string | null;
  acquiredAt: string | null;
  heartbeat: string | null;
  reason: string;
  eligibility: string;
}

export interface LeaseRecovery {
  name: string;
  recoveredAt: string;
  context: string | null;
  pid: number | null;
  task: string | null;
  run: string | null;
}

function ownerFields(raw: string): Partial<Owner> {
  try {
    const value = JSON.parse(raw) as unknown;
    return typeof value === "object" && value !== null ? value as Partial<Owner> : {};
  } catch { return {}; }
}

const text = (value: unknown): string | null => typeof value === "string" ? value : null;
const count = (value: unknown): number | null => Number.isSafeInteger(value) ? value as number : null;
const stamp = (value: unknown): string | null =>
  typeof value === "number" && Number.isFinite(value) && value > 0 && value < 8.64e15 ? new Date(value).toISOString() : null;

/** Read-only view of current leases and past recoveries. The lease token is never returned. */
export function workerLockDetails(root: string, limit = 100): { leases: LeaseDetail[]; recoveries: LeaseRecovery[] } {
  const file = join(root, "worker-locks.sqlite");
  try { lstatSync(file); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { leases: [], recoveries: [] };
    throw error;
  }
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    db.exec("PRAGMA busy_timeout = 2000");
    const has = (table: string) => db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(table) !== undefined;
    const leases = !has("leases") ? [] : (db.prepare("SELECT name, owner FROM leases ORDER BY name LIMIT ?").all(limit) as { name: string; owner: string }[])
      .map(row => {
        const owner = ownerFields(row.owner);
        let sameBoot: boolean | null = null;
        try { sameBoot = typeof owner.boot === "string" ? owner.boot === bootIdentity() : null; } catch { /* Unknown. */ }
        const { ownership } = assess(row.owner);
        return { name: row.name, ownership, ...currentVerdict(ownership), pid: count(owner.pid), group: count(owner.group),
          identity: text(owner.identity), boot: text(owner.boot), sameBoot, task: text(owner.task), run: text(owner.run),
          session: text(owner.session), acquiredAt: stamp(owner.acquiredAt), heartbeat: stamp(owner.heartbeat) };
      });
    const recoveries = !has("recoveries") ? [] : (db.prepare(
      "SELECT name, owner, recovered_at AS recoveredAt, context FROM recoveries ORDER BY recovered_at DESC LIMIT ?",
    ).all(limit) as { name: string; owner: string; recoveredAt: string; context: string | null }[]).map(row => {
      const owner = ownerFields(row.owner);
      return { name: row.name, recoveredAt: row.recoveredAt, context: row.context, pid: count(owner.pid), task: text(owner.task), run: text(owner.run) };
    });
    return { leases, recoveries };
  } finally { db.close(); }
}
