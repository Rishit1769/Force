import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import { createServer } from "../src/server/api.ts";
import { projectId } from "../src/core/paths.ts";
import { openRegistry } from "../src/core/registry.ts";
import { acquireLane, laneRoot, recordTask, type WorkerTaskRecord } from "../src/core/workerLanes.ts";

const RETRY = "22222222-2222-4222-8222-222222222222";

async function setup(t: { after: (fn: () => void | Promise<void>) => void }) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "force-ws-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const home = join(root, "force"), repo = join(root, "repo"), runs = join(repo, "docs/review/runs");
  mkdirSync(runs, { recursive: true });
  mkdirSync(join(repo, "docs/review/briefs"), { recursive: true });
  mkdirSync(home, { recursive: true });
  execFileSync("git", ["init", "-q", "-b", "main", repo], { stdio: "ignore" });
  const id = projectId(repo);
  const reg = openRegistry(join(home, "force.db"));
  reg.upsertProject({ id, name: "demo", path: repo });
  reg.close();
  writeFileSync(join(repo, "docs/review/briefs/a.md"), "brief");
  writeFileSync(join(runs, "a.out"), "second try\nEXIT=0\n");
  writeFileSync(join(runs, "a.out.previous-" + RETRY), "first try\nEXIT=1\n");
  writeFileSync(join(root, "outside.txt"), "outside secret");
  symlinkSync(join(root, "outside.txt"), join(runs, "link.out"));
  const lanes = laneRoot(home, id);
  mkdirSync(lanes, { recursive: true });
  const record = (recordId: string, started: string, exit: number): WorkerTaskRecord => ({
    id: recordId, project: id, specHash: "a".repeat(64), run: "r-20260101000000-abcdef", task: "T1", domain: "core",
    lane: "core", model: "m", brief: "docs/review/briefs/a.md", started, durationMs: 1000, session: null, mode: "fresh",
    rotation: null, exit, verificationAtExit: exit ? "worker failed" : "pending orchestrator review",
    contextBefore: null, contextAfter: null, first: null, usage: null,
    prompt: { stableHash: "", stableBytes: 0, submittedHash: "", submittedBytes: 0, systemHash: null, systemBytes: null, toolsHash: null, toolsBytes: null },
  });
  recordTask(lanes, record("11111111-1111-4111-8111-111111111111", "2026-01-01T00:00:00.000Z", 1));
  recordTask(lanes, record(RETRY, "2026-01-01T00:05:00.000Z", 0));
  const server = createServer({ port: 0, forceHome: home, mainHermesHome: join(root, "hermes") });
  await new Promise<void>(done => server.listen(0, "127.0.0.1", done));
  t.after(() => new Promise<void>(done => { server.closeAllConnections(); server.close(() => done()); }));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/projects/${id}`;
  const get = async (path: string, init?: RequestInit) => {
    const response = await fetch(base + path, init);
    return { status: response.status, body: await response.text() };
  };
  return { get, lanes, id };
}

test("execution view numbers attempts and maps each to its own output", async t => {
  const { get } = await setup(t);
  const { status, body } = await get("/execution");
  assert.equal(status, 200);
  const data = JSON.parse(body).data;
  assert.equal(data.project.name, "demo");
  assert.deepEqual(data.attempts.map((a: { number: number; output: string; exit: number; running: boolean }) => [a.number, a.output, a.exit, a.running]),
    [[1, "a.out.previous-" + RETRY, 1, false], [2, "a.out", 0, false]]);
  assert.ok(!data.outputs.some((file: { name: string }) => file.name === "link.out"));
});

test("log reads are limited to listed project logs", async t => {
  const { get } = await setup(t);
  const sources = JSON.parse((await get("/logs")).body).data.sources.map((s: { id: string }) => s.id);
  assert.deepEqual(sources.sort(), ["output:a.out", "output:a.out.previous-" + RETRY]);
  const content = JSON.parse((await get("/logs?source=output:a.out")).body).data;
  assert.deepEqual(content.lines, ["second try", "EXIT=0"]);
  for (const bad of ["output:link.out", "output:../../../outside.txt", "output:%2e%2e%2foutside.txt", "output:a.md", "events", "stderr", "/etc/hosts", ""]) {
    const response = await get("/logs?source=" + bad);
    assert.equal(response.status, 404, bad);
    assert.ok(!response.body.includes("outside secret"));
  }
});

test("lock view reports ownership without exposing the lease token", async t => {
  const { get, lanes } = await setup(t);
  const release = acquireLane(lanes, "core", "T1");
  t.after(() => release());
  const { body } = await get("/locks");
  const lease = JSON.parse(body).data.leases[0];
  assert.equal(lease.name, "core");
  assert.equal(lease.ownership, "live");
  assert.equal(lease.pid, process.pid);
  assert.equal(lease.sameBoot, true);
  assert.equal(lease.eligibility, "ineligible");
  assert.ok(!("token" in lease) && !body.includes('"token"'));
});

test("workstation routes reject foreign runs, unknown projects and writes", async t => {
  const { get, id } = await setup(t);
  for (const path of ["/execution?run=r-20260101000000-ffffff", "/locks?run=nonsense", "/logs?run=../x"]) {
    assert.equal((await get(path)).status, 404, path);
  }
  assert.equal((await get("/../ffffffffffff/execution")).status, 404);
  for (const path of ["/execution", "/locks", "/logs"]) {
    assert.equal((await get(path, { method: "POST" })).status, 405, path);
    assert.equal((await get(path, { headers: { origin: "http://evil.example" } })).status, 403, path);
  }
  assert.ok(id);
});
