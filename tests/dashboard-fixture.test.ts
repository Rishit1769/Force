import { test } from "node:test";
import assert from "node:assert/strict";
import { appendFileSync } from "node:fs";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import { createServer } from "../src/server/api.ts";
import { seedWorkstation } from "./fixtures/workstation.ts";

test("the workstation API describes a busy, recovering project without leaking lock tokens", async t => {
  const fixture = seedWorkstation();
  const server = createServer({ port: 0, forceHome: fixture.home, mainHermesHome: join(fixture.root, "hermes") });
  await new Promise<void>(done => server.listen(0, "127.0.0.1", done));
  t.after(async () => {
    await new Promise<void>(done => { server.closeAllConnections(); server.close(() => done()); });
    fixture.dispose();
  });
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/projects/`;
  const get = async (path: string) => {
    const response = await fetch(base + path);
    assert.equal(response.status, 200, path);
    const body = await response.text();
    assert.ok(!body.includes('"token"'), path);
    return JSON.parse(body);
  };

  const execution = (await get(fixture.id + "/execution")).data;
  const attempts = execution.attempts as { task: string; number: number; running: boolean; exit: number | null; run: string }[];
  assert.deepEqual(attempts.filter(a => a.running).map(a => a.task).sort(), ["T-F04", "T-F06"]);
  assert.deepEqual(attempts.filter(a => a.task === "T-F05").map(a => [a.number, a.exit]), [[1, 1], [2, 0]]);
  assert.equal(attempts.find(a => a.task === "T-F06" && !a.running)?.exit, null);
  assert.equal(execution.project.branch, "feature/atlas-storage");
  assert.equal(execution.blocks[0].task, "T-F07");

  const locks = (await get(fixture.id + "/locks")).data;
  const ownership = Object.fromEntries(locks.leases.map((l: { name: string; ownership: string }) => [l.name, l.ownership]));
  assert.deepEqual(ownership, { launcher: "terminated", planning: "live", storage: "live" });
  assert.equal(locks.leases.find((l: { name: string }) => l.name === "launcher").eligibility, "eligible during active runs");
  assert.deepEqual(locks.legacy.map((l: { name: string }) => l.name), ["docs"]);
  assert.equal(locks.recoveries[0].name, "parser");

  appendFileSync(join(fixture.home, "runs", fixture.currentRun, "stderr.log"),
    "request failed: Bearer abcdefghijklmnop123456 api_key=zzzzzzzzzzzz\n");
  const log = (await get(fixture.id + "/logs?source=stderr")).data;
  assert.equal(log.lines.at(-1), "request failed: [REDACTED] api_key=[REDACTED]");

  const detail = (await get(fixture.id)).data;
  assert.equal(detail.implementation.plan.phases.length, 5);

  const empty = (await get(fixture.emptyId + "/execution")).data;
  assert.deepEqual([empty.attempts, empty.spec], [[], null]);
});
