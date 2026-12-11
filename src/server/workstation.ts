/** Read-only views used by the workstation screens. Every list and file read is bounded. */
import { execFileSync } from "node:child_process";
import { lstatSync, readdirSync, statSync } from "node:fs";
import { basename, join } from "node:path";
import { HermesReader, orchestratorTrace } from "../core/activity.ts";
import { tailLines } from "../core/collectors/logs.ts";
import { lockHolder } from "../core/lock.ts";
import { readPlan } from "../core/plan.ts";
import type { Project, Registry, Run } from "../core/registry.ts";
import { readTailInside, resolveInside } from "../core/safefs.ts";
import { readSpec } from "../core/spec.ts";
import { laneRoot, taskRecords, workerBlock, type WorkerBlock } from "../core/workerLanes.ts";
import { recoverWorkerLocks, legacyLockNames, workerLockDetails } from "../core/workerLock.ts";
import { liveWorkers } from "../core/workers.ts";

const OUTPUT_DIR = "docs/review/runs";
const BRIEF_DIR = "docs/review/briefs";
const MAX_FILES = 500;
const MAX_ATTEMPTS = 500;
const LOG_BYTES = 512 * 1024;
const LOG_LINES = 4000;
const NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,240}$/;
const ARCHIVE_RE = /^(.+)\.previous-([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/;

interface FileEntry { name: string; size: number; mtime: string }

/** Regular files only, newest first. Symlinks and unsafe names are ignored. */
function files(root: string, dir: string, accept: (name: string) => boolean): FileEntry[] {
  try {
    const path = resolveInside(root, dir);
    return readdirSync(path).filter(name => NAME_RE.test(name) && accept(name)).flatMap(name => {
      try {
        const stat = lstatSync(join(path, name));
        return stat.isFile() ? [{ name, size: stat.size, mtime: stat.mtime.toISOString() }] : [];
      } catch { return []; }
    }).sort((a, b) => b.mtime.localeCompare(a.mtime)).slice(0, MAX_FILES);
  } catch { return []; }
}

const isOutput = (name: string) => name !== "run-ds.sh" && (/\.(out|log|txt)$/.test(name) || ARCHIVE_RE.test(name));
const stem = (name: string) => name.replace(ARCHIVE_RE, "$1").replace(/\.(md|out|log|txt)$/, "");

function branchOf(repo: string): string | null {
  try {
    return execFileSync("git", ["-C", repo, "-c", "core.fsmonitor=false", "rev-parse", "--abbrev-ref", "HEAD"],
      { encoding: "utf8", timeout: 2000, stdio: ["ignore", "pipe", "ignore"] }).trim().slice(0, 200) || null;
  } catch { return null; }
}

export function executionView(home: string, reg: Registry, project: Project) {
  const root = laneRoot(home, project.id);
  const records = taskRecords(root, MAX_ATTEMPTS).filter(row => row.project === project.id);
  const outputs = files(project.path, OUTPUT_DIR, isOutput);
  const live = liveWorkers(home, project.id, project.path).map(worker => ({
    pid: worker.pid, childPid: worker.childPid ?? null, run: worker.runId,
    brief: basename(worker.brief), startedAt: worker.startedAt,
  }));

  const spec = (() => { try { return readSpec(project.path); } catch { return null; } })();
  const approval = spec ? reg.getApproval(project.id, spec.hash) : undefined;
  const stored = spec ? readPlan(home, project.id, spec) : null;
  const tasks = stored?.state === "valid" ? stored.plan.phases.flatMap(phase => phase.tasks) : [];
  const blocks = spec ? tasks.flatMap<WorkerBlock>(task => {
    const block = workerBlock(root, spec.hash, task.id);
    return block ? [block] : [];
  }) : [];

  // Oldest first, so each attempt is numbered within its task.
  const ordered = [...records].reverse();
  const seen = new Map<string, number>();
  const numbered = ordered.map(row => {
    const key = row.specHash + ":" + row.task;
    const number = (seen.get(key) ?? 0) + 1;
    seen.set(key, number);
    return { row, number };
  });
  const attempts = numbered.map(({ row, number }, index) => {
    const brief = row.brief === undefined ? null : basename(row.brief);
    // A retry archives the previous output under the retrying attempt's own ID.
    const retry = brief === null ? undefined : ordered.slice(index + 1).find(next => next.brief === row.brief);
    const output = brief === null ? undefined : retry
      ? outputs.find(file => ARCHIVE_RE.exec(file.name)?.[2] === retry.id && stem(file.name) === stem(brief))
      : outputs.find(file => !ARCHIVE_RE.test(file.name) && stem(file.name) === stem(brief) && file.mtime >= row.started);
    const running = row.exit === null && !retry && live.some(worker => worker.run === row.run && worker.brief === brief);
    return {
      id: row.id, run: row.run, task: row.task, domain: row.domain, lane: row.lane, model: row.model,
      brief, output: output?.name ?? null, number, started: row.started, durationMs: row.durationMs,
      exit: row.exit, running, session: row.session, mode: row.mode, rotation: row.rotation,
      verificationAtExit: row.verificationAtExit, usage: row.usage,
    };
  });

  return {
    project: { id: project.id, name: project.name, branch: branchOf(project.path) },
    spec: spec === null ? null : {
      hash: spec.hash, approved: approval !== undefined && spec.statusApproved, approvedAt: approval?.approvedAt ?? null,
    },
    attempts, blocks, live,
    briefs: files(project.path, BRIEF_DIR, name => name.endsWith(".md")),
    outputs,
  };
}

const MAX_TRACED = 60;
const TRACE_MESSAGES = 500;
const READ_BYTES = 2 * 1024 * 1024;

/**
 * Records behind the Command Network that the other views do not carry: timed
 * worker tool calls, and how often the orchestrator opened each worker report.
 * Orchestrator events are often untimed, so reads are counted, never placed in time.
 */
export function networkView(home: string, hermesHome: string, project: Project, run: Run | undefined) {
  const tools: { attempt: string; at: string; kind: string; text: string; failed: boolean }[] = [];
  // Keys come from agent-written paths, so they are collected in a Map.
  const reads = new Map<string, number>();
  let untimed = 0;
  let capped = 0;
  if (run === undefined) return { run: null, tools, reads: {}, truncated: false, untimed, capped, readsPartial: false };

  const attempts = taskRecords(laneRoot(home, project.id), MAX_ATTEMPTS)
    .filter(row => row.project === project.id && row.run === run.id);
  const traced = attempts.filter(row => row.session !== null).slice(0, MAX_TRACED);
  const hermes = new HermesReader(hermesHome);
  try {
    for (const row of traced) {
      // With no recorded end, the next dispatch into the same session bounds the attempt.
      const next = attempts.filter(other => other.session === row.session && other.started > row.started)
        .reduce<number>((first, other) => Math.min(first, Date.parse(other.started)), Infinity);
      const end = row.durationMs === null ? next - 1 : Date.parse(row.started) + row.durationMs + 1000;
      const until = Number.isFinite(end) ? new Date(end).toISOString() : undefined;
      const trace = hermes.trace(row.session!, project.path, TRACE_MESSAGES, row.started, until);
      if (trace.capped) capped++;
      // A resumed session holds earlier tasks too, so the attempt's own window bounds it.
      for (const action of trace.actions) {
        if (action.at === null) untimed++;
        else tools.push({ attempt: row.id, at: action.at, kind: action.kind, text: action.text, failed: action.status === "failed" });
      }
    }
  } finally { hermes.close(); }

  // Only names of files that exist become keys: redaction covers values, not keys.
  const outputs = new Set(files(project.path, OUTPUT_DIR, isOutput).map(file => file.name));
  for (const action of orchestratorTrace(tailLines(run.eventsPath, READ_BYTES), project.path).actions) {
    if (action.launchedBrief !== undefined || (action.kind !== "reviewing" && action.kind !== "inspecting")) continue;
    for (const file of action.files) {
      if (!file.startsWith(OUTPUT_DIR + "/")) continue;
      const name = basename(file);
      if (!outputs.has(name)) continue;
      reads.set(name, (reads.get(name) ?? 0) + 1);
    }
  }
  const readsPartial = (() => { try { return run.eventsPath !== null && statSync(run.eventsPath).size > READ_BYTES; } catch { return false; } })();
  return { run: run.id, tools, reads: Object.fromEntries(reads), truncated: attempts.filter(row => row.session !== null).length > MAX_TRACED, untimed, capped, readsPartial };
}

export function lockView(home: string, reg: Registry, project: Project) {
  const root = laneRoot(home, project.id);
  // Current leases are probed once, below; only legacy entries need inspection.
  const inspections = recoverWorkerLocks(root, legacyLockNames(root), false, false, "");
  const { leases, recoveries } = workerLockDetails(root);
  const run = lockHolder(reg, project.id);
  return {
    run: run === undefined || run === null ? null : { pid: run.pid, runId: run.runId, orchestrator: run.orchestrator, acquiredAt: run.acquiredAt },
    leases,
    legacy: inspections.filter(item => item.source === "legacy")
      .map(item => ({ name: item.name, reason: item.reason, eligibility: item.eligibility })),
    recoveries,
  };
}

export interface LogSource { id: string; label: string; kind: "events" | "stderr" | "output"; size: number; mtime: string | null; run: string | null }

function runFile(home: string, run: Run, kind: "events" | "stderr"): string | null {
  return kind === "events" ? run.eventsPath : join(home, "runs", run.id, "stderr.log");
}

export function logSources(home: string, project: Project, run: Run | undefined): { run: string | null; sources: LogSource[] } {
  const sources: LogSource[] = [];
  if (run) {
    for (const kind of ["events", "stderr"] as const) {
      const path = runFile(home, run, kind);
      try {
        const stat = path === null ? null : lstatSync(path);
        if (stat?.isFile()) sources.push({ id: kind, kind, run: run.id, size: stat.size, mtime: stat.mtime.toISOString(),
          label: kind === "events" ? "orchestrator events" : "orchestrator stderr" });
      } catch { /* The run wrote no such log. */ }
    }
  }
  for (const file of files(project.path, OUTPUT_DIR, isOutput)) {
    sources.push({ id: "output:" + file.name, kind: "output", label: file.name, size: file.size, mtime: file.mtime, run: null });
  }
  return { run: run?.id ?? null, sources };
}

/** Returns null unless `source` names a log that belongs to this project. */
export function logContent(home: string, project: Project, run: Run | undefined, source: string) {
  const found = logSources(home, project, run).sources.find(item => item.id === source);
  if (!found) return null;
  let text: string | null;
  try {
    if (found.kind === "output") text = readTailInside(project.path, OUTPUT_DIR + "/" + found.label, LOG_BYTES);
    else {
      const path = runFile(home, run!, found.kind)!;
      text = readTailInside(join(path, ".."), basename(path), LOG_BYTES);
    }
  } catch { return null; }
  const lines = (text ?? "").split("\n");
  if (lines.at(-1) === "") lines.pop();
  // A tail read can start in the middle of a line; drop that fragment.
  const clipped = found.size > LOG_BYTES;
  if (clipped) lines.shift();
  return { source, truncated: clipped || lines.length > LOG_LINES, size: found.size, lines: lines.slice(-LOG_LINES) };
}
