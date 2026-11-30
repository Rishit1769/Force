import { laneRoot, taskRecords, type Usage, type WorkerTaskRecord } from "../core/workerLanes.ts";
import { readPlan } from "../core/plan.ts";
import { readSpec } from "../core/spec.ts";
import type { Project } from "../core/registry.ts";

export function cacheShare(rows: (Usage | null)[]): number | null {
  const measured = rows.filter((row): row is Usage => row !== null && (row.promptTokens !== undefined || row.fresh !== null) && row.cached !== null);
  const input = measured.reduce((sum, row) => sum + (row.promptTokens ?? (row.fresh! + row.cached! + (row.written ?? 0))), 0);
  return input ? measured.reduce((sum, row) => sum + row.cached!, 0) / input : null;
}

export function workerMetrics(home: string, projects: Project[], from: number) {
  const records = projects.flatMap(project => {
    const tasks = taskRecords(laneRoot(home, project.id)).filter(row => row.project === project.id && Date.parse(row.started) >= from);
    if (!tasks.length) return [];
    const spec = (() => { try { return readSpec(project.path); } catch { return null; } })();
    const stored = spec ? readPlan(home, project.id, spec) : null;
    const verified = new Set(stored?.state === "valid"
      ? stored.plan.phases.flatMap(phase => phase.tasks.filter(task => task.state === "verified" && task.commits.length > 0))
        .map(task => task.id.toUpperCase()) : []);
    return tasks.map(row => ({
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
