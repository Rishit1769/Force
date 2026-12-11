/** Pure Command Network logic. No React; the only import is a type, so it can be unit-tested directly. */
import type { Status } from "./model.ts";

export type EventType = "dispatch" | "correction" | "execution" | "report" | "failure" | "check";

export const EVENT_LABEL: Record<EventType, string> = {
  dispatch: "Task dispatch",
  correction: "Correction attempt",
  execution: "Execution event",
  report: "Completion report",
  failure: "Failure",
  check: "FORCE check",
};

export interface NetAttempt {
  id: string; task: string; lane: string; number: number; started: string; durationMs: number | null;
  exit: number | null; running: boolean; brief: string | null; output: string | null;
}
export interface ToolEvent { attempt: string; at: string; kind: string; text: string; failed: boolean }
export interface Check { command: string; passed: boolean; at: string }

export interface NetEvent {
  id: string;
  type: EventType;
  at: number;
  /** Null for events that belong to the orchestrator alone. */
  lane: string | null;
  attempt: string | null;
  /** down: to the worker. up: to the orchestrator. local: stays where it was recorded. */
  direction: "down" | "up" | "local";
  text: string;
  source: string;
  /** "observed": a record states it. "interpreted": the record is real, its link to earlier work is inferred. */
  provenance: "observed" | "interpreted";
}

export interface Window { start: number; end: number }

export function runWindow(attempts: NetAttempt[], run: { startedAt: string; endedAt: string | null } | null, now: number): Window | null {
  const starts = attempts.map(a => Date.parse(a.started));
  const ends = attempts.map(a => a.running ? now : Date.parse(a.started) + (a.durationMs ?? 0));
  if (run) {
    starts.push(Date.parse(run.startedAt));
    ends.push(run.endedAt === null ? now : Date.parse(run.endedAt));
  }
  const known = starts.filter(Number.isFinite);
  if (known.length === 0) return null;
  const start = Math.min(...known);
  return { start, end: Math.max(start + 1000, ...ends.filter(Number.isFinite)) };
}

export function buildEvents(attempts: NetAttempt[], tools: ToolEvent[], checks: Check[], window: Window): NetEvent[] {
  const events: NetEvent[] = [];
  const byId = new Map(attempts.map(a => [a.id, a]));
  for (const a of attempts) {
    const base = { lane: a.lane, attempt: a.id, provenance: "observed" as const };
    const start = Date.parse(a.started);
    events.push({ ...base, id: a.id + ":start", type: a.number > 1 ? "correction" : "dispatch", at: start, direction: "down",
      provenance: a.number > 1 ? "interpreted" : "observed",
      text: a.number > 1 ? `Attempt ${a.number} dispatched for ${a.task}` : `Dispatched ${a.task}`,
      source: "Worker attempt record" + (a.brief ? " · brief " + a.brief : "") });
    if (a.running || a.exit === null || a.durationMs === null) continue;
    events.push({ ...base, id: a.id + ":end", type: a.exit === 0 ? "report" : "failure", at: start + a.durationMs, direction: "up",
      text: `Worker exited ${a.exit} on ${a.task}`,
      source: "Worker attempt record" + (a.output ? " · output " + a.output : "") });
  }
  tools.forEach((tool, index) => {
    const a = byId.get(tool.attempt);
    if (a) events.push({ id: `${tool.attempt}:tool:${index}`, type: "execution", at: Date.parse(tool.at), lane: a.lane, attempt: a.id,
      direction: "local", provenance: "observed", text: (tool.failed ? "Failed: " : "") + tool.text, source: "Hermes worker session tool call" });
  });
  checks.forEach((check, index) => {
    const at = Date.parse(check.at);
    if (at >= window.start && at <= window.end) events.push({ id: "check:" + index, type: "check", at, lane: null, attempt: null,
      direction: "local", provenance: "observed", text: `${check.passed ? "Passed" : "Failed"}: ${check.command}`, source: "FORCE verification record" });
  });
  return events.filter(e => Number.isFinite(e.at)).sort((a, b) => a.at - b.at);
}

export interface LaneAt<A extends NetAttempt> {
  status: Status;
  /** The latest attempt dispatched by the viewed time; null before the first. */
  attempt: A | null;
  elapsedMs: number | null;
}

/**
 * What proves verification. The plan records which tasks are verified but not
 * when; only FORCE's completion receipt carries a time.
 */
export interface Verification {
  /** Attempts whose work the plan records as verified. */
  verified: ReadonlySet<string>;
  /** Time of the completion receipt, or null when there is none. */
  at: number | null;
}

/** `current` means the view shows today's records rather than a moment in the past. */
export function verifiedBy(proof: Verification, id: string, t: number, current: boolean): boolean {
  return proof.verified.has(id) && (current || (proof.at !== null && t >= proof.at));
}

/**
 * A lane's state at time `t`. `attempts` is one lane's, oldest first. An attempt
 * with no recorded end counts as interrupted once the run ended or the lane moved on.
 */
export function laneAt<A extends NetAttempt>(attempts: A[], proof: Verification, t: number, runEnd: number | null, current: boolean): LaneAt<A> {
  let index = -1;
  while (index + 1 < attempts.length && Date.parse(attempts[index + 1].started) <= t) index++;
  if (index < 0) return { status: "waiting", attempt: null, elapsedMs: null };
  const attempt = attempts[index];
  const start = Date.parse(attempt.started);
  const live: Status = attempt.number > 1 ? "recovery" : "running";
  const ended = (elapsedMs: number | null): LaneAt<A> => ({
    status: attempt.exit === null ? "interrupted" : attempt.exit !== 0 ? "failed"
      : verifiedBy(proof, attempt.id, t, current) ? "completed" : "unverified",
    attempt, elapsedMs,
  });
  if (!attempt.running) {
    if (attempt.durationMs !== null) {
      return t < start + attempt.durationMs ? { status: live, attempt, elapsedMs: t - start } : ended(attempt.durationMs);
    }
    // No end time: the outcome is known only from today's record, or once the run was over.
    if (current ? attempt.exit !== null || (runEnd !== null && t >= runEnd) : runEnd !== null && t >= runEnd) return ended(null);
  }
  return { status: live, attempt, elapsedMs: t - start };
}

export const BOX = { width: 212, height: 92, gap: 20, offset: 260, orch: 200 };

export interface Placed { lane: string; side: 1 | -1; x: number; y: number; height: number; path: [number, number][] }

/** Lanes alternate right and left of the orchestrator, in order of first dispatch. */
export function layoutNetwork(lanes: { name: string; extra: number }[]): { nodes: Placed[]; halfWidth: number; halfHeight: number } {
  const columns = [lanes.filter((_, i) => i % 2 === 0), lanes.filter((_, i) => i % 2 === 1)];
  const nodes: Placed[] = [];
  let halfHeight = 90;
  columns.forEach((column, c) => {
    const side = c === 0 ? 1 : -1;
    const heights = column.map(lane => BOX.height + lane.extra);
    const total = heights.reduce((a, b) => a + b, 0) + BOX.gap * Math.max(0, column.length - 1);
    halfHeight = Math.max(halfHeight, total / 2);
    let y = -total / 2;
    column.forEach((lane, k) => {
      const port = column.length > 1 ? -48 + k * 96 / (column.length - 1) : 0;
      const edge = side * BOX.offset;
      const fromEdge = Math.abs(k - (column.length - 1) / 2);
      const bend = side * Math.max(BOX.orch / 2 + 16, BOX.orch / 2 + 20 + fromEdge * 22 * Math.min(1, 3 / column.length));
      const anchor = y + 40;
      nodes.push({ lane: lane.name, side, x: side > 0 ? edge : edge - BOX.width, y, height: heights[k],
        path: [[side * BOX.orch / 2, port], [bend, port], [bend, anchor], [edge, anchor]] });
      y += heights[k] + BOX.gap;
    });
  });
  // The margin leaves room for the inferred lines, which run outside the nodes.
  return { nodes, halfWidth: BOX.offset + BOX.width + 56, halfHeight };
}

/** The point a fraction `k` of the way along a polyline. */
export function pointAlong(path: [number, number][], k: number): [number, number] {
  const lengths = path.slice(1).map((p, i) => Math.abs(p[0] - path[i][0]) + Math.abs(p[1] - path[i][1]));
  let left = Math.min(1, Math.max(0, k)) * lengths.reduce((a, b) => a + b, 0);
  for (let i = 0; i < lengths.length; i++) {
    if (left <= lengths[i] || i === lengths.length - 1) {
      const f = lengths[i] ? left / lengths[i] : 0;
      return [path[i][0] + (path[i + 1][0] - path[i][0]) * f, path[i][1] + (path[i + 1][1] - path[i][1]) * f];
    }
    left -= lengths[i];
  }
  return path[0];
}

export interface Relation { from: string; to: string; why: string }

/**
 * Lanes related through the plan's phase dependencies. This is inferred from the
 * plan: it is never a message between workers, which FORCE cannot send.
 */
export function inferredRelations(attempts: NetAttempt[], phases: { id: string; dependsOn: string[]; tasks: { id: string }[] }[], lane: string): Relation[] {
  const phaseOf = new Map(phases.flatMap(p => p.tasks.map(t => [t.id.toUpperCase(), p] as const)));
  const found = new Map<string, Relation>();
  for (const a of attempts) {
    for (const b of attempts) {
      if (a.lane === b.lane || (a.lane !== lane && b.lane !== lane)) continue;
      const before = phaseOf.get(a.task), after = phaseOf.get(b.task);
      if (!before || !after || !after.dependsOn.some(d => d.toUpperCase() === before.id.toUpperCase())) continue;
      const key = a.lane + ">" + b.lane;
      if (!found.has(key)) found.set(key, { from: a.lane, to: b.lane, why: `${b.task} (${after.id}) depends on phase ${before.id}, which includes ${a.task}` });
    }
  }
  return [...found.values()];
}
