import { test } from "node:test";
import assert from "node:assert/strict";
import { buildEvents, inferredRelations, laneAt, layoutNetwork, pointAlong, runWindow, verifiedBy, type NetAttempt } from "../dashboard/lib/network.ts";

const T = Date.parse("2026-01-01T00:00:00.000Z");
const at = (s: number) => new Date(T + s * 1000).toISOString();
const attempt = (over: Partial<NetAttempt> = {}): NetAttempt => ({
  id: "a", task: "T1", lane: "core", number: 1, started: at(10), durationMs: 20_000, exit: 1, running: false, brief: "a.md", output: "a.out", ...over,
});

test("events carry only what records state", () => {
  const attempts = [attempt(), attempt({ id: "b", number: 2, started: at(40), exit: null, durationMs: null })];
  const window = runWindow(attempts, { startedAt: at(0), endedAt: at(60) }, T)!;
  assert.deepEqual(window, { start: T, end: T + 60_000 });
  const events = buildEvents(attempts, [{ attempt: "a", at: at(15), kind: "testing", text: "pytest", failed: true }],
    [{ command: "pytest", passed: true, at: at(50) }, { command: "old", passed: true, at: at(-500) }], window);
  assert.deepEqual(events.map(e => [e.type, e.direction]), [
    ["dispatch", "down"], ["execution", "local"], ["failure", "up"], ["correction", "down"], ["check", "local"]]);
  assert.equal(events[1].text, "Failed: pytest");
  assert.deepEqual(events.map(e => e.provenance), ["observed", "observed", "observed", "interpreted", "observed"]);
});

const proof = (ids: string[] = [], at: number | null = null) => ({ verified: new Set(ids), at });

test("a lane's state follows the viewed time and never invents an end", () => {
  const first = attempt(), retry = attempt({ id: "b", number: 2, started: at(40), exit: 0, durationMs: 10_000 });
  const state = (t: number) => laneAt([first, retry], proof(), T + t * 1000, null, false).status;
  assert.deepEqual([state(0), state(15), state(35), state(45), state(55)], ["waiting", "running", "failed", "recovery", "unverified"]);
  const open = attempt({ exit: null, durationMs: null });
  assert.equal(laneAt([open], proof(), T + 90_000, null, false).status, "running");
  assert.equal(laneAt([open], proof(), T + 90_000, T + 60_000, false).status, "interrupted");
  const noEnd = attempt({ exit: 1, durationMs: null });
  assert.equal(laneAt([noEnd], proof(), T + 30_000, T + 60_000, false).status, "running");
  assert.equal(laneAt([noEnd], proof(), T + 30_000, null, true).status, "failed");
});

test("a replay never shows verification at the worker's exit", () => {
  const done = attempt({ exit: 0 });
  const state = (t: number, receipt: number | null, current = false) =>
    laneAt([done], proof(["a"], receipt), T + t * 1000, null, current).status;
  // The worker exits at 30 s. Without a receipt, no replayed moment is verified.
  assert.deepEqual([state(30, null), state(9000, null)], ["unverified", "unverified"]);
  // With one, verification appears at the receipt and not before.
  assert.deepEqual([state(30, T + 50_000), state(49, T + 50_000), state(50, T + 50_000)], ["unverified", "unverified", "completed"]);
  // Today's records may say verified without saying when.
  assert.equal(state(30, null, true), "completed");
  assert.equal(verifiedBy(proof([], T), "a", T + 1, true), false);
});

test("layout alternates sides and packets stay on their path", () => {
  const { nodes } = layoutNetwork(["a", "b", "c"].map(name => ({ name, extra: 0 })));
  assert.deepEqual(nodes.map(n => [n.lane, n.side]), [["a", 1], ["c", 1], ["b", -1]]);
  assert.ok(nodes[1].y >= nodes[0].y + nodes[0].height);
  assert.deepEqual(pointAlong([[0, 0], [10, 0], [10, 10]], 0.75), [10, 5]);
  assert.deepEqual(pointAlong([[0, 0], [10, 0]], 7), [10, 0]);
});

test("plan dependencies are the only source of lane relationships", () => {
  const phases = [{ id: "P1", dependsOn: [], tasks: [{ id: "t1" }] }, { id: "P2", dependsOn: ["P1"], tasks: [{ id: "t2" }] }];
  const attempts = [attempt(), attempt({ id: "c", lane: "ui", task: "T2" })];
  assert.deepEqual(inferredRelations(attempts, phases, "ui").map(r => [r.from, r.to]), [["core", "ui"]]);
  assert.deepEqual(inferredRelations(attempts, [], "ui"), []);
});
