import { linkSync, lstatSync, mkdirSync, readdirSync, renameSync } from "node:fs";
import { join } from "node:path";
import { readFileInside, writeFileInside } from "./safefs.ts";

export const WORKER_PROTOCOL = "sqlite-lanes-v2";
export const WORKER_PROTOCOL_EXIT = 78;
const protocolFile = "worker-protocol";
const fenceFile = "worker-protocol-fence";
const retired = 'printf "%s\\n" "Incompatible historical FORCE worker launcher. Start a new FORCE run." >&2\nexit 78\n';

export class WorkerProtocolError extends Error {}

function entry(path: string) {
  return lstatSync(path, { throwIfNoEntry: false });
}

export function legacyLockDirectory(root: string): string {
  return entry(join(root, "legacy-locks"))?.isDirectory() ? join(root, "legacy-locks") : join(root, "locks");
}

export function workerProtocolReady(root: string): boolean {
  if (!entry(root)?.isDirectory()) return false;
  return readFileInside(root, protocolFile) === WORKER_PROTOCOL + "\n" &&
    readFileInside(root, "locks") === WORKER_PROTOCOL + "\n";
}

export function requireWorkerProtocol(root: string, version: string | undefined): void {
  if (version !== WORKER_PROTOCOL || !workerProtocolReady(root)) {
    throw new WorkerProtocolError("Incompatible FORCE worker launcher or lock registry. Start a current FORCE run after worker protocol maintenance.");
  }
}

function incompatibleSnapshots(home: string, project: string): string[] {
  const runs = join(home, "runs");
  if (!entry(runs)?.isDirectory()) return [];
  const environments: string[] = [];
  for (const run of readdirSync(runs, { withFileTypes: true })) {
    if (!run.isDirectory()) continue;
    const dir = join(runs, run.name, "plan-tools", "worker");
    if (!entry(join(dir, "run-worker.sh"))?.isFile()) continue;
    const env = readFileInside(dir, "worker.env");
    if (env === retired) continue;
    if (!env) throw new WorkerProtocolError("Cannot identify the project of historical launcher " + run.name);
    const owner = /^export FORCE_PROJECT_ID='([a-f0-9]{12})'$/m.exec(env)?.[1];
    if (!owner) throw new WorkerProtocolError("Cannot identify the project of historical launcher " + run.name);
    if (owner === project && !env.split("\n").includes("export FORCE_WORKER_PROTOCOL='" + WORKER_PROTOCOL + "'")) {
      environments.push(dir);
    }
  }
  return environments;
}

/** The caller holds the project run lock. Migration also requires a host quiescence check. */
export function prepareWorkerProtocol(home: string, project: string, root: string, verifyQuiescence?: () => void): void {
  const snapshots = incompatibleSnapshots(home, project);
  const oldPath = join(root, "locks");
  const legacyPath = join(root, "legacy-locks");
  const old = entry(oldPath);
  const ready = workerProtocolReady(root);
  if (ready && !snapshots.length) return;
  if ((snapshots.length || old?.isDirectory() || entry(legacyPath) || old) && !verifyQuiescence) {
    throw new WorkerProtocolError("Worker protocol maintenance required. Run force recover-worker --apply --legacy-quiesced --lane LANE TASK_ID after workers finish.");
  }
  verifyQuiescence?.();

  for (const dir of snapshots) {
    const original = readFileInside(dir, "worker.env")!;
    const archive = readFileInside(dir, "worker.env.historical");
    if (archive === null) writeFileInside(dir, "worker.env.historical", original, 0o600);
    else if (archive !== original) throw new WorkerProtocolError("Historical launcher environment changed during maintenance.");
    writeFileInside(dir, "worker.env", retired, 0o600);
  }

  mkdirSync(root, { recursive: true, mode: 0o700 });
  if (old?.isDirectory()) {
    if (entry(legacyPath)) throw new WorkerProtocolError("Both legacy lock directories exist. Worker protocol remains disabled.");
    renameSync(oldPath, legacyPath);
  }
  if (!entry(oldPath)) {
    // Publish atomically without replacing a legacy directory created concurrently.
    writeFileInside(root, fenceFile, WORKER_PROTOCOL + "\n", 0o400);
    linkSync(join(root, fenceFile), oldPath);
  }
  if (readFileInside(root, "locks") !== WORKER_PROTOCOL + "\n") {
    throw new WorkerProtocolError("Unable to fence the legacy worker lock directory.");
  }
  verifyQuiescence?.();
  writeFileInside(root, protocolFile, WORKER_PROTOCOL + "\n", 0o600);
}
