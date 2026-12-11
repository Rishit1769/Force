import { test } from "node:test";
import assert from "node:assert/strict";
import { agentFor, attemptStatus, verifiedAttempts, buildTimeline, layoutGraph, parseLogLine, taskStatus, tickStep, duration } from "../dashboard/lib/model.ts";

const attempt = (over: Partial<Parameters<typeof attemptStatus>[0]> = {}) => ({
  id: "a", run: "r", task: "T1", lane: "core", number: 1, started: "2026-01-01T00:00:00.000Z",
  durationMs: 60_000, exit: 0, running: false, ...over,
});

test("attempt and task status never turn a worker exit into completion", () => {
  assert.equal(attemptStatus(attempt(), false), "unverified");
  assert.equal(attemptStatus(attempt(), true), "completed");
  assert.equal(attemptStatus(attempt({ exit: 1 }), false), "failed");
  assert.equal(attemptStatus(attempt({ exit: null }), false), "interrupted");
  assert.equal(attemptStatus(attempt({ exit: null, running: true }), false), "running");
  assert.equal(attemptStatus(attempt({ exit: null, running: true, number: 2 }), false), "recovery");
  assert.equal(taskStatus({ id: "T1", state: "running" }, [attempt({ exit: 1 })]), "failed");
  assert.equal(taskStatus({ id: "T1", state: "blocked" }, []), "blocked");
  assert.equal(taskStatus({ id: "T2", state: "pending" }, [attempt()]), "waiting");
});

test("timeline keeps lanes apart and leaves unrecorded ends unknown", () => {
  const now = Date.parse("2026-01-01T00:10:00.000Z");
  const timeline = buildTimeline([
    attempt({ id: "b", lane: "ui", exit: null, durationMs: null, started: "2026-01-01T00:02:00.000Z" }),
    attempt({ id: "c", exit: null, durationMs: null, running: true, started: "2026-01-01T00:05:00.000Z", number: 2 }),
    attempt(),
  ], new Set(), { startedAt: "2025-12-31T23:59:00.000Z", endedAt: null }, now)!;
  assert.deepEqual(timeline.lanes.map(lane => [lane.name, lane.blocks.map(b => b.attempt.id)]), [["core", ["a", "c"]], ["ui", ["b"]]]);
  assert.equal(timeline.lanes[1].blocks[0].end, null);
  assert.equal(timeline.lanes[0].blocks[1].end, now);
  assert.equal(timeline.end, now);
  assert.equal(buildTimeline([], new Set(), null, now), null);
  assert.ok(tickStep(1 / 1000) * (1 / 1000) >= 90);
});

test("graph layout is deterministic and follows dependency depth", () => {
  const phase = (id: string, dependsOn: string[], state = "pending") => ({ id, description: id, state, dependsOn, tasks: [] });
  const phases = [phase("P1", [], "verified"), phase("P2", ["P1"]), phase("P3", ["P1"]), phase("P4", ["P2", "P3"])];
  const first = layoutGraph(phases);
  assert.deepEqual(first.nodes.map(n => n.stage), [0, 1, 1, 2]);
  assert.notEqual(first.nodes[1].y, first.nodes[2].y);
  assert.deepEqual(first.edges.map(e => e.satisfied), [true, true, false, false]);
  assert.deepEqual(layoutGraph(phases), first);
  assert.equal(layoutGraph([phase("A", ["B"]), phase("B", ["A"])]).nodes.length, 2);
  assert.equal(layoutGraph([]).width, 8);
});

test("log lines report only the type and time they carry", () => {
  assert.deepEqual(parseLogLine("ERROR something broke", 1), { n: 1, raw: "ERROR something broke", type: null, at: null });
  const parsed = parseLogLine('{"type":"system","subtype":"init","timestamp":"2026-01-01T00:00:00Z"}', 2);
  assert.equal(parsed.type, "system.init");
  assert.equal(parsed.at, Date.parse("2026-01-01T00:00:00Z"));
  assert.equal(parseLogLine("{broken", 3).type, null);
  assert.equal(duration(125_000), "2m 05s");
  assert.equal(duration(null), "—");
});

test("an attempt finds its activity record by brief file and session", () => {
  const workers = [{ brief: "docs/review/briefs/a.md", sessionId: "s2" }];
  const of = (over: object) => agentFor(workers, { run: "r", brief: "a.md", session: "s2", running: false, ...over }, "r");
  assert.equal(of({}), workers[0]);
  assert.equal(of({ session: "s1" }), undefined);
  assert.equal(of({ session: null }), undefined);
  assert.equal(of({ session: null, running: true }), workers[0]);
  assert.equal(of({ run: "other" }), undefined);
});

test("only the latest successful attempt of a verified task counts as verified", () => {
  const attempts = [
    attempt({ id: "first" }),
    attempt({ id: "second", started: "2026-01-01T00:05:00.000Z" }),
    attempt({ id: "failed", started: "2026-01-01T00:09:00.000Z", exit: 1 }),
    attempt({ id: "other", task: "T2" }),
  ];
  const tasks = [{ id: "t1", state: "verified" }, { id: "T2", state: "running" }];
  assert.deepEqual([...verifiedAttempts(attempts, tasks)], ["second"]);
});
