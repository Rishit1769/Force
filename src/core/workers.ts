import { readdirSync, readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { pidAlive } from "./lock.ts";

export interface WorkerProcess {
  pid: number;
  childPid?: number;
  hermesEffort?: string;
  repo: string;
  runId: string;
  executor: string;
  brief: string;
  startedAt: string;
}

/** Session rows and missing EXIT markers are history, not proof of a live process. */
export function liveWorkers(home: string, id: string, repo: string): WorkerProcess[] {
  const dir = join(home, "worker-state", id);
  let names: string[];
  try { names = readdirSync(dir); } catch { return []; }
  return names.flatMap(name => {
    if (!name.endsWith(".json")) return [];
    try {
      const worker = JSON.parse(readFileSync(join(dir, name), "utf8")) as WorkerProcess;
      if (worker.repo !== repo || !Number.isSafeInteger(worker.pid) || worker.pid <= 1 || !pidAlive(worker.pid)) return [];
      const command = execFileSync("ps", ["-p", String(worker.pid), "-o", "command="], { encoding: "utf8", timeout: 2000 });
      return command.includes(worker.executor) && command.includes(worker.brief) ? [worker] : [];
    } catch { return []; }
  });
}

export function stopRunWorkers(home: string, id: string, repo: string, runId: string): void {
  for (const worker of liveWorkers(home, id, repo)) {
    if (worker.runId !== runId) continue;
    try { process.kill(worker.pid, "SIGTERM"); } catch { /* already gone */ }
  }
}
