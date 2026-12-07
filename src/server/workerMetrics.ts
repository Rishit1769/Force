import { laneRoot, taskRecords, workerBlock, type Usage, type WorkerTaskRecord } from "../core/workerLanes.ts";
import { projectWorkerLocks, type LockInspection } from "../core/workerLock.ts";
import { readPlan } from "../core/plan.ts";
import { readSpec } from "../core/spec.ts";
import type { Project } from "../core/registry.ts";

export function cacheShare(rows: (Usage | null)[]): number | null {
  const measured = rows.filter((row): row is Usage => row !== null && (row.promptTokens !== undefined || row.fresh !== null) && row.cached !== null);
  const input = measured.reduce((sum, row) => sum + (row.promptTokens ?? (row.fresh! + row.cached! + (row.written ?? 0))), 0);
  return input ? measured.reduce((sum, row) => sum + row.cached!, 0) / input : null;
}

export function workerMetrics(home: string, projects: Project[], from: number) {
  const laneLocks: (LockInspection & { project: string; projectName: string })[] = [];
  type BlockedTask = { task: string; lane: string | null; lockName: string | null; reason: string };
  const blockedTasks: (BlockedTask & { project: string; projectName: string; status: string })[] = [];
  const records = projects.flatMap(project => {
    const root = laneRoot(home, project.id);
    const tasks = taskRecords(root).filter(row => row.project === project.id);
    const locks = projectWorkerLocks(root);
    const spec = (() => { try { return readSpec(project.path); } catch { return null; } })();
    const stored = spec ? readPlan(home, project.id, spec) : null;
    const planned = stored?.state === "valid" ? stored.plan.phases.flatMap(phase => phase.tasks) : [];
    const verified = new Set(planned.filter(task => task.state === "verified" && task.commits.length > 0)
      .map(task => task.id.toUpperCase()));
    const blocked = spec ? planned.filter(task => task.state !== "verified").flatMap<BlockedTask>(task => {
      const block = workerBlock(root, spec.hash, task.id);
      if (block && !tasks.some(row => row.specHash === spec.hash && row.task === block.task && row.started > block.at)) {
        return [{ task: task.id, lane: block.lane, lockName: block.lockName, reason: block.reason }];
      }
      // Older launchers wrote no contention record. Retain plan evidence.
      const reason = task.state === "blocked" ? task.evidence.find(item => /(?:legacy .*lane lock|worker lock contention)/i.test(item)) : undefined;
      if (!reason) return [];
      const lane = /\blegacy ([a-z][a-z0-9-]*) lane lock\b/i.exec(reason)?.[1]?.toLowerCase() ?? null;
      return [{ task: task.id, lane, lockName: lane, reason: "Worker lock contention recorded in plan" }];
    }) : [];
    for (const lock of locks) laneLocks.push({ ...lock, project: project.id, projectName: project.name });
    for (const task of blocked) {
      blockedTasks.push({ ...task, project: project.id, projectName: project.name,
        status: task.lockName && !locks.some(lock => lock.name === task.lockName) ? "Lock cleared" : "Blocked" });
    }
    return tasks.filter(row => Date.parse(row.started) >= from).map(row => ({
      ...row, projectName: project.name,
      verification: spec?.hash === row.specHash && verified.has(row.task) ?
        "verified in plan" : row.verificationAtExit,
    }));
  }).sort((a, b) => b.started.localeCompare(a.started)).slice(0, 1000);
  const measure = (rows: WorkerTaskRecord[], key: keyof Usage): number | null => {
    const values = rows.flatMap(row => row.usage?.[key] == null ? [] : [row.usage[key]!]);
    return values.length ? values.reduce((sum, value) => sum + value, 0) : null;
  };
  const summarise = (rows: WorkerTaskRecord[]) => ({
    attempts: rows.length,
    measured: rows.filter(row => row.usage?.fresh != null).length,
    freshInput: measure(rows, "fresh"),
    cachedInput: measure(rows, "cached"),
    cacheWrite: measure(rows, "written"),
    output: measure(rows, "output"),
    reasoning: measure(rows, "reasoning"),
    allowance: measure(rows, "allowance"),
    firstShare: cacheShare(rows.map(row => row.first)),
    wholeShare: cacheShare(rows.map(row => row.usage)),
  });
  const classified = records.filter(row => row.mode === "resumed" || row.mode === "fresh");
  const resumed = classified.filter(row => row.mode === "resumed").length;
  const verifiedAttempts = new Map<string, WorkerTaskRecord[]>();
  for (const row of records) {
    if (row.verification !== "verified in plan") continue;
    const key = [row.project, row.specHash, row.task].join(":");
    const attempts = verifiedAttempts.get(key) ?? [];
    attempts.push(row);
    verifiedAttempts.set(key, attempts);
  }
  const perVerified = (key: "fresh" | "allowance") => {
    const complete = [...verifiedAttempts.values()].filter(attempts => attempts.every(row => row.usage?.[key] != null));
    const sum = measure(complete.flat(), key);
    return { value: sum === null ? null : sum / complete.length, measured: complete.length };
  };
  const groups = new Map<string, WorkerTaskRecord[]>();
  const rotations = new Map<string, number>();
  for (const row of records) {
    const group = [row.project, row.domain].join(":");
    const list = groups.get(group) ?? [];
    list.push(row);
    groups.set(group, list);
    if (row.rotation) rotations.set(row.rotation, (rotations.get(row.rotation) ?? 0) + 1);
  }
  return {
    laneLocks, blockedTasks,
    totals: summarise(records),
    fresh: classified.length - resumed, resumed, unknown: records.length - classified.length,
    reuseRate: classified.length === 0 ? null : resumed / classified.length,
    verified: verifiedAttempts.size, freshPerVerified: perVerified("fresh"), allowancePerVerified: perVerified("allowance"),
    byMode: ["fresh", "resumed"].map(name => ({ name, ...summarise(records.filter(row => row.mode === name)) })),
    byDomain: [...groups.values()].map(rows => ({ name: rows[0].domain, project: rows[0].project,
      ...summarise(rows) })).sort((a, b) => (b.freshInput ?? 0) - (a.freshInput ?? 0)),
    rotations: [...rotations].map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count),
    recent: records.slice(0, 50).map(({ prompt, ...row }) => row),
  };
}
