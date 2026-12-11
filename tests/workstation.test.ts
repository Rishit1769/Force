import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { DatabaseSync } from "node:sqlite";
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
  return { get, lanes, id, root, home, repo };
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

test("network view counts untimed report reads and rejects another project's run", async t => {
  const { get } = await setup(t);
  assert.deepEqual(JSON.parse((await get("/network")).body).data, { run: null, tools: [], reads: {}, truncated: false, untimed: 0, capped: 0, readsPartial: false });
  assert.equal((await get("/network?run=r-20260101000000-abcdef")).status, 404);
});

const CLAUDE_EVENTS = (repo: string) => [
  { type: "assistant", message: { content: [{ type: "tool_use", id: "t1", name: "Bash", input: { command: "cat docs/review/runs/a.out" } }] } },
  { type: "assistant", message: { content: [{ type: "tool_use", id: "t2", name: "Read", input: { file_path: repo + "/docs/review/runs/a.out" } }] } },
  { type: "assistant", message: { content: [{ type: "text", text: "docs/review/runs/a.out looks fine" }] } },
  { type: "assistant", message: { content: [{ type: "tool_use", id: "t3", name: "Read", input: { file_path: repo + "/docs/review/runs/api_key=zzzzzzzzzzzz.out" } }] } },
];
const CODEX_EVENTS = () => [
  { type: "item.completed", item: { id: "i1", type: "command_execution", command: "/bin/zsh -lc 'tail -20 docs/review/runs/a.out'", exit_code: 0 } },
  { type: "item.completed", item: { id: "i2", type: "agent_message", text: "reviewed" } },
];

for (const [orchestrator, events, expected] of [["claude", CLAUDE_EVENTS, 2], ["codex", CODEX_EVENTS, 1]] as const) {
  test(`network view reads ${orchestrator} records without inventing times`, async t => {
    const { get, id, root, home, repo, lanes } = await setup(t);
    const run = "r-20260101000000-abcdef";
    const eventsPath = join(root, "events.jsonl");
    writeFileSync(eventsPath, events(repo).map(event => JSON.stringify(event)).join("\n") + "\n");
    const reg = openRegistry(join(home, "force.db"));
    reg.insertRun({ id: run, projectId: id, orchestrator, promptKind: "start", eventsPath });
    reg.close();
    mkdirSync(join(repo, "docs/review/runs"), { recursive: true });
    writeFileSync(join(repo, "docs/review/runs/a.out"), "EXIT=0\n");

    mkdirSync(join(root, "hermes"), { recursive: true });
    const db = new DatabaseSync(join(root, "hermes/state.db"));
    db.exec("CREATE TABLE messages (id INTEGER PRIMARY KEY, session_id TEXT, role TEXT, tool_calls TEXT, content TEXT, timestamp REAL)");
    const insert = db.prepare("INSERT INTO messages (session_id, role, tool_calls, timestamp) VALUES ('s1', 'assistant', ?, ?)");
    const call = (command: string) => JSON.stringify([{ type: "function", function: { name: "terminal", arguments: JSON.stringify({ command }) } }]);
    const start = Date.parse("2026-01-01T00:10:00.000Z") / 1000;
    insert.run(call("pytest -q"), start + 1);
    insert.run(call("pytest api_key=zzzzzzzzzzzz"), start + 2);
    insert.run(call("ruff check"), null);
    insert.run(call("pytest before-this-attempt"), start - 600);
    db.close();
    recordTask(lanes, { id: "33333333-3333-4333-8333-333333333333", project: id, specHash: "a".repeat(64), run, task: "T2", domain: "core",
      lane: "core", model: "m", brief: "docs/review/briefs/a.md", started: "2026-01-01T00:10:00.000Z", durationMs: 60_000, session: "s1", mode: "fresh",
      rotation: null, exit: 0, verificationAtExit: "pending orchestrator review", contextBefore: null, contextAfter: null, first: null, usage: null,
      prompt: { stableHash: "", stableBytes: 0, submittedHash: "", submittedBytes: 0, systemHash: null, systemBytes: null, toolsHash: null, toolsBytes: null } });

    // Interrupted, with no recorded end: the next task in the resumed session bounds it.
    recordTask(lanes, { id: "44444444-4444-4444-8444-444444444444", project: id, specHash: "a".repeat(64), run, task: "T3", domain: "core",
      lane: "core", model: "m", brief: "docs/review/briefs/b.md", started: "2026-01-01T00:20:00.000Z", durationMs: null, session: "s2", mode: "fresh",
      rotation: null, exit: null, verificationAtExit: "pending orchestrator review", contextBefore: null, contextAfter: null, first: null, usage: null,
      prompt: { stableHash: "", stableBytes: 0, submittedHash: "", submittedBytes: 0, systemHash: null, systemBytes: null, toolsHash: null, toolsBytes: null } });
    recordTask(lanes, { id: "55555555-5555-4555-8555-555555555555", project: id, specHash: "a".repeat(64), run, task: "T4", domain: "core",
      lane: "core", model: "m", brief: "docs/review/briefs/c.md", started: "2026-01-01T00:30:00.000Z", durationMs: 60_000, session: "s2", mode: "fresh",
      rotation: null, exit: 0, verificationAtExit: "pending orchestrator review", contextBefore: null, contextAfter: null, first: null, usage: null,
      prompt: { stableHash: "", stableBytes: 0, submittedHash: "", submittedBytes: 0, systemHash: null, systemBytes: null, toolsHash: null, toolsBytes: null } });
    const later = new DatabaseSync(join(root, "hermes/state.db"));
    const add = later.prepare("INSERT INTO messages (session_id, role, tool_calls, timestamp) VALUES (?, 'assistant', ?, ?)");
    add.run("s2", call("interrupted-work"), start + 601);
    add.run("s2", call("next-task-work"), start + 1201);
    for (let i = 0; i < 100; i++) add.run("s2", call("step " + i), start + 1202 + i / 10);
    later.close();

    const { body } = await get("/network?run=" + run);
    const data = JSON.parse(body).data;
    const of = (attempt: string) => data.tools.filter((tool: { attempt: string }) => tool.attempt.startsWith(attempt));
    assert.deepEqual(of("3333").map((tool: { at: string }) => tool.at), ["2026-01-01T00:10:01.000Z", "2026-01-01T00:10:02.000Z"]);
    assert.equal(of("4444").length, 1, "an interrupted attempt does not absorb the next task's calls");
    assert.equal(of("5555").length, 101, "every call of a long attempt is read");
    assert.equal(data.capped, 0);
    assert.equal(data.untimed, 1);
    assert.deepEqual(data.reads, { "a.out": expected });
    assert.ok(!body.includes("zzzzzzzzzzzz"), "tool text is redacted");
    assert.ok(!body.includes("before-this-attempt"));
  });
}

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
