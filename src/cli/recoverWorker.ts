import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { acquireLock, lockHolder, pidAlive, releaseLock } from "../core/lock.ts";
import { forceHome } from "../core/paths.ts";
import { readPlan } from "../core/plan.ts";
import { openRegistry, openRegistryReadOnly } from "../core/registry.ts";
import { readSpec } from "../core/spec.ts";
import { hashText, laneRoot, taskRecords, workerBlock } from "../core/workerLanes.ts";
import { prepareWorkerProtocol } from "../core/workerProtocol.ts";
import { recoverWorkerLocks } from "../core/workerLock.ts";

function requireQuietLegacyWorkers(home: string, project: string): void {
  const processes = execFileSync("/bin/ps", ["-axo", "comm=,args="], { encoding: "utf8", timeout: 5000 });
  if (processes.split("\n").some(line =>
    /^\s*(?:\S*\/)?(?:node|bash|python[\d.]*|hermes)\s/.test(line) &&
    /\/runtime\/(?:domain-worker|worker)\.[jt]s\s|\/run-worker\.sh\s|\bhermes\s+chat\b/.test(line))) {
    throw new Error("Stop legacy FORCE workers and Hermes sessions before recovering ownerless locks.");
  }
  const dir = join(home, "worker-state", project);
  let files: string[];
  try { files = readdirSync(dir); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    return;
  }
  for (const name of files.filter(file => file.endsWith(".json"))) {
    const { pid, childPid } = JSON.parse(readFileSync(join(dir, name), "utf8"));
    const valid = (value: unknown): value is number => Number.isSafeInteger(value) && Number(value) > 1;
    if (!valid(pid) || (childPid !== undefined && !valid(childPid))) throw new Error("Unusable legacy worker process record.");
    let groupAlive = false;
    if (childPid !== undefined) {
      try { process.kill(-childPid, 0); groupAlive = true; }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error; }
    }
    if (pidAlive(pid) || (childPid !== undefined && pidAlive(childPid)) || groupAlive) {
      throw new Error("A recorded legacy worker PID or process group is still occupied.");
    }
  }
}

export async function cmdRecoverWorker(args: string[]): Promise<number> {
  const apply = args.includes("--apply");
  const legacy = args.includes("--legacy-quiesced");
  const laneIndex = args.indexOf("--lane");
  const lane = laneIndex === -1 ? undefined : args[laneIndex + 1];
  const ids = args.filter((arg, index) => !["--apply", "--dry-run", "--legacy-quiesced"].includes(arg) &&
    (laneIndex === -1 || (index !== laneIndex && index !== laneIndex + 1)));
  try {
    if (!ids.length || ids.some(id => !/^[a-z0-9][a-z0-9_.-]{0,79}$/i.test(id)) ||
      (laneIndex !== -1 && (ids.length !== 1 || !lane || !/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*(?:--[2-8])?$/.test(lane))) ||
      (apply && args.includes("--dry-run"))) {
      throw new Error("Usage: force recover-worker [--dry-run | --apply] [--legacy-quiesced] [--lane LANE] TASK_ID...");
    }
    const repo = execFileSync("git", ["rev-parse", "--show-toplevel"], { encoding: "utf8" }).trim();
    const home = forceHome();
    const registry = apply && legacy ? openRegistry() : openRegistryReadOnly();
    try {
      const project = registry.getProjectByPath(repo);
      if (!project) throw new Error("Repository is not registered with FORCE.");
      const token = randomUUID();
      if (apply && legacy && !acquireLock(registry, project.id, token, "worker-recovery").ok) {
        throw new Error("Wait for the active FORCE run to finish before applying legacy recovery.");
      }
      try {
        if (legacy) {
          if (!apply && lockHolder(registry, project.id)?.alive) throw new Error("Wait for the active FORCE run to finish before verifying legacy quiescence.");
          requireQuietLegacyWorkers(home, project.id);
        }
        const spec = readSpec(repo);
        if (!spec?.statusApproved || !registry.getApproval(project.id, spec.hash)) throw new Error("Current specification must match FORCE approval.");
        const stored = readPlan(home, project.id, spec);
        if (stored.state !== "valid") throw new Error("An approved implementation plan is required.");
        const root = laneRoot(home, project.id);
        const records = taskRecords(root).filter(record => record.specHash === spec.hash);
        const tasks = [...new Set(ids.map(id => id.toUpperCase()))].map(id => {
          const phase = stored.plan.phases.find(item => item.tasks.some(task => task.id.toUpperCase() === id));
          const task = phase?.tasks.find(item => item.id.toUpperCase() === id);
          if (!task || !phase || task.state === "verified") throw new Error("Expected an unfinished plan task: " + id);
          const last = records.find(record => record.task === id);
          const block = workerBlock(root, spec.hash, id);
          return { id, phase: phase.id, planState: task.state,
            lane: lane ?? block?.lane ?? last?.lane ?? null, blockedLock: block?.lockName };
        });
        if (apply && legacy) prepareWorkerProtocol(home, project.id, root, () => requireQuietLegacyWorkers(home, project.id));
        const results = tasks.map(task => {
          const names = ["task--" + hashText(task.id).slice(0, 24)];
          if (task.lane) names.push(task.lane);
          if (task.blockedLock) names.push(task.blockedLock);
          return { ...task, laneResolution: task.lane ? "resolved" : "unknown; supply --lane from the worker brief",
            locks: recoverWorkerLocks(root, [...new Set(names)], apply, legacy, JSON.stringify(task)) };
        });
        process.stdout.write(JSON.stringify(results, null, 2) + "\n");
        return results.some(result => !result.lane || result.locks.some(lock => !["recovered", "recoverable", "recoverable legacy lock", "unlocked"].includes(lock.state))) ? 1 : 0;
      } finally {
        if (apply && legacy) releaseLock(registry, project.id, token);
      }
    } finally { registry.close(); }
  } catch (error) {
    process.stderr.write((error instanceof Error ? error.message : String(error)) + "\n");
    return 2;
  }
}
