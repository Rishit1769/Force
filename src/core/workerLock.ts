import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { lstatSync, mkdirSync, readFileSync, readdirSync, renameSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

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
      return fields[0] === "Z" ? null : fields[19];
    }
    const output = execFileSync("/bin/ps", ["-p", String(pid), "-o", "state=,lstart="], {
      encoding: "utf8", timeout: 2000, env: { ...process.env, LC_ALL: "C", TZ: "UTC" }, stdio: ["ignore", "pipe", "pipe"],
    }).trim();
    return output.startsWith("Z") ? null : output.replace(/^\S+\s+/, "");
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
  return rows.split("\n").some(line => {
    const [id, state] = line.trim().split(/\s+/);
    return Number(id) === group && !state?.startsWith("Z");
  });
}

function stale(raw: string): boolean {
  try {
    const owner = JSON.parse(raw) as Owner;
    if (typeof owner.token !== "string" || typeof owner.boot !== "string" ||
      !Number.isSafeInteger(owner.pid) || owner.pid <= 1 || typeof owner.identity !== "string" ||
      !(owner.group === null || (Number.isSafeInteger(owner.group) && owner.group > 1))) return false;
    if (owner.boot !== bootIdentity()) return true;
    if (owner.group !== null && groupAlive(owner.group)) return false;
    return processIdentity(owner.pid) !== owner.identity;
  } catch { return false; }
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
  const path = join(root, "locks", name);
  try { lstatSync(path); return path; }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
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
    if (legacyPath(root, name) || (existing !== undefined && !stale(existing))) {
      throw new Error("Lane " + name + " is busy. Use force recover-worker to inspect its lock.");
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

export function recoverWorkerLocks(root: string, names: string[], apply: boolean, legacy: boolean, context: string) {
  const inspect = (db: DatabaseSync | null) => names.map(name => {
    const path = legacyPath(root, name);
    const raw = db ? read(db, name) : undefined;
    if (path) {
      if (!legacy || raw !== undefined || !lstatSync(path).isDirectory() || readdirSync(path).length) {
        return { name, state: "legacy lock requires maintainer review" };
      }
      if (apply) {
        // Preserve the exact directory and its timestamps. Old launchers must be quiesced.
        const dir = join(root, "recovered-locks");
        mkdirSync(dir, { recursive: true, mode: 0o700 });
        renameSync(path, join(dir, name + "." + randomUUID()));
        archive(db!, name, "legacy directory", context);
      }
      return { name, state: apply ? "recovered" : "recoverable legacy lock" };
    }
    if (raw === undefined) return { name, state: "unlocked" };
    if (!stale(raw)) return { name, state: "active or ownership unproven" };
    if (apply) archive(db!, name, raw, context);
    return { name, state: apply ? "recovered" : "recoverable" };
  });
  if (apply) return transaction(root, inspect);
  let db: DatabaseSync | null = null;
  try {
    try { lstatSync(join(root, "worker-locks.sqlite")); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return inspect(null);
      throw error;
    }
    db = new DatabaseSync(join(root, "worker-locks.sqlite"), { readOnly: true });
    return inspect(db);
  } finally { db?.close(); }
}
