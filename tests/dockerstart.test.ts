import { test } from "node:test";
import assert from "node:assert/strict";
import { ensureDockerRunning } from "../src/core/runtime/dockerStart.ts";

/** Virtual clock: sleeps advance time without waiting. */
function clock(): { sleep: (ms: number) => Promise<void>; slept: number[] } {
  const slept: number[] = [];
  return {
    slept,
    sleep: async (ms: number) => {
      slept.push(ms);
    },
  };
}

test("an already-running daemon is returned immediately without launching", async () => {
  let launches = 0;
  const c = clock();
  const result = await ensureDockerRunning({
    platform: "darwin",
    daemonOk: () => true,
    launch: () => {
      launches += 1;
    },
    sleep: c.sleep,
  });
  assert.equal(result.ok, true);
  assert.equal(result.started, false);
  assert.equal(result.waitedMs, 0);
  assert.equal(launches, 0);
  assert.deepEqual(c.slept, []);
});

test("a stopped daemon launches Docker Desktop and waits for a stable engine", async () => {
  let launches = 0;
  let calls = 0;
  const c = clock();
  const logs: string[] = [];
  const result = await ensureDockerRunning({
    platform: "darwin",
    pollMs: 2000,
    timeoutMs: 60_000,
    daemonOk: () => {
      calls += 1;
      // initial probe + first poll fail, then two consecutive successes.
      return calls > 2;
    },
    launch: () => {
      launches += 1;
    },
    sleep: c.sleep,
    log: (line) => logs.push(line),
  });
  assert.equal(launches, 1);
  assert.equal(result.ok, true);
  assert.equal(result.started, true);
  assert.equal(result.waitedMs, 6000);
  assert.deepEqual(c.slept, [2000, 2000, 2000]);
  assert.ok(logs.includes("Docker is not running; starting Docker Desktop…"), JSON.stringify(logs));
  assert.ok(logs.includes("Docker is ready (6s)."), JSON.stringify(logs));
});

test("a daemon that never answers times out with the configured budget", async () => {
  const c = clock();
  const result = await ensureDockerRunning({
    platform: "darwin",
    timeoutMs: 6000,
    pollMs: 2000,
    daemonOk: () => false,
    launch: () => {},
    sleep: c.sleep,
  });
  assert.equal(result.ok, false);
  assert.equal(result.started, true);
  assert.equal(result.waitedMs, 6000);
  assert.equal(result.detail, "Docker did not become ready within 6s");
  assert.deepEqual(c.slept, [2000, 2000, 2000]);
});

test("non-macOS platforms fail closed without launching", async () => {
  let launches = 0;
  const result = await ensureDockerRunning({
    platform: "linux",
    daemonOk: () => false,
    launch: () => {
      launches += 1;
    },
    sleep: async () => {},
  });
  assert.equal(result.ok, false);
  assert.equal(result.started, false);
  assert.equal(launches, 0);
  assert.equal(
    result.detail,
    "Docker is not running and automatic start is only supported on macOS.",
  );
});

test("a failing launcher fails closed with the clipped error", async () => {
  const result = await ensureDockerRunning({
    platform: "darwin",
    daemonOk: () => false,
    launch: () => {
      throw new Error("Unable to find application named 'Docker'");
    },
    sleep: async () => {},
  });
  assert.equal(result.ok, false);
  assert.equal(result.started, false);
  assert.equal(result.detail, "Unable to find application named 'Docker'");
});
