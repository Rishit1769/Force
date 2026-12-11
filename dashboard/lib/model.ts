/** Pure view logic. No React and no imports, so it can be unit-tested directly. */

export type Status =
  | "completed" | "unverified" | "running" | "recovery" | "failed" | "interrupted" | "blocked" | "waiting";

export const STATUS_LABEL: Record<Status, string> = {
  completed: "Completed",
  unverified: "Exited 0, unverified",
  running: "Running",
  recovery: "Retry running",
  failed: "Failed",
  interrupted: "Interrupted",
  blocked: "Blocked",
  waiting: "Waiting",
};

export interface AttemptLike {
  id: string;
  run: string;
  task: string;
  lane: string;
  number: number;
  started: string;
  durationMs: number | null;
  exit: number | null;
  running: boolean;
}

export function attemptStatus(attempt: AttemptLike, verified: boolean): Status {
  if (attempt.running) return attempt.number > 1 ? "recovery" : "running";
  if (attempt.exit === null) return "interrupted";
  if (attempt.exit !== 0) return "failed";
  return verified ? "completed" : "unverified";
}

/**
 * Attempts whose work was verified: for a verified task, its latest successful
 * attempt. An earlier one that exited 0 was superseded, so it stays unverified.
 */
export function verifiedAttempts(attempts: AttemptLike[], tasks: { id: string; state: string }[]): Set<string> {
  const verified = new Set(tasks.filter(t => t.state === "verified").map(t => t.id.toUpperCase()));
  const latest = new Map<string, AttemptLike>();
  for (const attempt of attempts) {
    const seen = latest.get(attempt.task);
    if (verified.has(attempt.task) && attempt.exit === 0 && (!seen || attempt.started > seen.started)) latest.set(attempt.task, attempt);
  }
  return new Set([...latest.values()].map(a => a.id));
}

/** `attempts` must be oldest first. Recorded plan state wins only where no attempt says more. */
export function taskStatus(task: { id: string; state: string }, attempts: AttemptLike[]): Status {
  if (task.state === "verified") return "completed";
  const latest = attempts.filter(a => a.task === task.id.toUpperCase()).at(-1);
  if (latest?.running) return attemptStatus(latest, false);
  if (task.state === "blocked") return "blocked";
  if (latest) return attemptStatus(latest, false);
  return task.state === "running" ? "running" : "waiting";
}

export interface TimelineBlock<A extends AttemptLike> {
  attempt: A;
  status: Status;
  start: number;
  /** Null when no end was recorded. */
  end: number | null;
}
export interface TimelineLane<A extends AttemptLike> { name: string; blocks: TimelineBlock<A>[] }
export interface Timeline<A extends AttemptLike> { start: number; end: number; lanes: TimelineLane<A>[] }

export function buildTimeline<A extends AttemptLike>(
  attempts: A[],
  verified: ReadonlySet<string>,
  window: { startedAt: string; endedAt: string | null } | null,
  now: number,
): Timeline<A> | null {
  const lanes = new Map<string, TimelineBlock<A>[]>();
  for (const attempt of [...attempts].sort((a, b) => a.started.localeCompare(b.started))) {
    const start = Date.parse(attempt.started);
    if (!Number.isFinite(start)) continue;
    const end = attempt.running ? Math.max(now, start) : attempt.durationMs === null ? null : start + attempt.durationMs;
    const blocks = lanes.get(attempt.lane) ?? [];
    blocks.push({ attempt, status: attemptStatus(attempt, verified.has(attempt.id)), start, end });
    lanes.set(attempt.lane, blocks);
  }
  const all = [...lanes.values()].flat();
  const starts = all.map(block => block.start);
  const ends = all.map(block => block.end ?? block.start);
  if (window) {
    const opened = Date.parse(window.startedAt);
    const closed = window.endedAt === null ? now : Date.parse(window.endedAt);
    if (Number.isFinite(opened)) starts.push(opened);
    if (Number.isFinite(closed)) ends.push(closed);
  }
  if (starts.length === 0) return null;
  const start = Math.min(...starts);
  return {
    start,
    end: Math.max(start + 1000, ...ends),
    lanes: [...lanes].map(([name, blocks]) => ({ name, blocks })),
  };
}

const STEPS = [1, 5, 10, 30, 60, 120, 300, 600, 1800, 3600, 10800, 21600, 43200, 86400, 604800].map(s => s * 1000);

/** Smallest round tick interval that keeps labels at least `minPx` apart. */
export function tickStep(pxPerMs: number, minPx = 90): number {
  return STEPS.find(step => step * pxPerMs >= minPx) ?? STEPS[STEPS.length - 1];
}

export interface WorkerLike { brief: string | null; sessionId: string | null }

/**
 * The live-activity record for an attempt. Activity is keyed by brief path and
 * attempts by file name, and a retry reuses the brief, so the session must agree.
 */
export function agentFor<W extends WorkerLike>(workers: W[], attempt: { run: string; brief: string | null; session: string | null; running: boolean }, runId: string | null): W | undefined {
  if (attempt.brief === null || runId !== attempt.run) return undefined;
  const worker = workers.find(w => w.brief?.split("/").at(-1) === attempt.brief);
  return worker && (attempt.session === null ? attempt.running : worker.sessionId === attempt.session) ? worker : undefined;
}

export interface GraphTask { id: string; description: string; state: string }
export interface GraphPhase { id: string; description: string; state: string; dependsOn: string[]; tasks: GraphTask[] }
export interface GraphNode { phase: GraphPhase; stage: number; x: number; y: number; width: number; height: number }
export interface GraphEdge { from: string; to: string; satisfied: boolean }

export const NODE = { width: 232, gap: 72, header: 40, task: 48, pad: 8, top: 36 };

/** Columns are dependency depth; rows keep plan order, so the same plan always draws the same way. */
export function layoutGraph(phases: GraphPhase[]): { nodes: GraphNode[]; edges: GraphEdge[]; width: number; height: number } {
  const byId = new Map(phases.map(phase => [phase.id.toUpperCase(), phase]));
  const depth = new Map<string, number>();
  const stageOf = (id: string, path: Set<string>): number => {
    const known = depth.get(id);
    if (known !== undefined) return known;
    if (path.has(id)) return 0;
    path.add(id);
    const parents = byId.get(id)!.dependsOn.map(d => d.toUpperCase()).filter(d => byId.has(d));
    const value = parents.length === 0 ? 0 : 1 + Math.max(...parents.map(parent => stageOf(parent, path)));
    path.delete(id);
    depth.set(id, value);
    return value;
  };
  const filled: number[] = [];
  const nodes = phases.map(phase => {
    const stage = stageOf(phase.id.toUpperCase(), new Set());
    const height = NODE.header + phase.tasks.length * NODE.task + NODE.pad;
    const y = filled[stage] ?? NODE.top;
    filled[stage] = y + height + 24;
    return { phase, stage, x: NODE.pad + stage * (NODE.width + NODE.gap), y, width: NODE.width, height };
  });
  const edges = phases.flatMap(phase => phase.dependsOn.flatMap(dependency => {
    const parent = byId.get(dependency.toUpperCase());
    return parent ? [{ from: parent.id, to: phase.id, satisfied: parent.state === "verified" }] : [];
  }));
  return {
    nodes, edges,
    width: Math.max(0, ...nodes.map(n => n.x + n.width)) + NODE.pad,
    height: Math.max(0, ...nodes.map(n => n.y + n.height)) + NODE.pad,
  };
}

export function duration(ms: number | null): string {
  if (ms === null || !Number.isFinite(ms) || ms < 0) return "—";
  const s = Math.floor(ms / 1000);
  if (s < 60) return s + "s";
  if (s < 3600) return Math.floor(s / 60) + "m " + String(s % 60).padStart(2, "0") + "s";
  return Math.floor(s / 3600) + "h " + String(Math.floor(s % 3600 / 60)).padStart(2, "0") + "m";
}

export interface LogLine { n: number; raw: string; at: number | null; type: string | null }

/** Reads only what the line itself states: no severity or time is guessed. */
export function parseLogLine(raw: string, n: number): LogLine {
  if (raw.startsWith("{")) {
    try {
      const value = JSON.parse(raw) as { type?: unknown; subtype?: unknown; timestamp?: unknown };
      const at = typeof value.timestamp === "string" ? Date.parse(value.timestamp) : Number.NaN;
      const type = typeof value.type === "string" ? value.type + (typeof value.subtype === "string" ? "." + value.subtype : "") : null;
      return { n, raw, type, at: Number.isFinite(at) ? at : null };
    } catch { /* A clipped or non-JSON line stays plain text. */ }
  }
  return { n, raw, type: null, at: null };
}
