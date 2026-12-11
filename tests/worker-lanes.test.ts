import { once } from "node:events";
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { acquireLane, assignment, laneRoot, primerPath, readRecord, rotation, savePrimer, taskRecords, workerBlock, type LaneState, type Primer } from "../src/core/workerLanes.ts";
import { recoverWorkerLocks, WORKER_LOCK_BLOCKED_EXIT } from "../src/core/workerLock.ts";
import { hashText } from "../src/core/workerLanes.ts";
import { blankUsage, parseFirstRequest, usageDelta } from "../src/core/workerUsage.ts";
import { readSpec } from "../src/core/spec.ts";
import { prepareWorkerProtocol, WORKER_PROTOCOL, WORKER_PROTOCOL_EXIT } from "../src/core/workerProtocol.ts";
import { workerMetrics } from "../src/server/workerMetrics.ts";
import { acquireLock, releaseLock } from "../src/core/lock.ts";
import { openRegistry } from "../src/core/registry.ts";
import { projectId } from "../src/core/paths.ts";
import { planDirectory, PLAN_FILE } from "../src/core/plan.ts";
import { fixturePlan } from "./fixtures/plan.ts";

const metadata = (task: string, domain = "provider-streaming", more = "") => `FORCE-Task: ${task}\nFORCE-Domain: ${domain}\n${more}\n## Objective\nImplement the next streaming behavior.\n`;

test("lane assignment uses stable domain names and deliberate, bounded parallel slots", () => {
  assert.equal(assignment(metadata("T1")).lane, assignment(metadata("T2")).lane);
  assert.throws(() => assignment(metadata("T1", "p03-streaming-r20261201")), /stable domain/);
  assert.throws(() => assignment(metadata("T1", "provider-streaming", "FORCE-Lane-Slot: 2")), /parallel lane/i);
  assert.equal(assignment(metadata("T1", "provider-streaming", "FORCE-Lane-Slot: 2\nFORCE-Parallel-Reason: independent files")).lane, "provider-streaming--2");
});

test("rotation keeps the four-task, six-hour and 120k guards", () => {
  const state: LaneState = { session: "local-one", tasks: 2, last: 0, failed: false, fingerprint: "one" };
  assert.equal(rotation(state, "one", 1, { anchor: 120_000 }), null);
  assert.equal(rotation(state, "one", 1, { anchor: 120_001 }), "context limit");
  assert.equal(rotation(state, "one", 1, { anchor: null }), "context size unavailable");
  assert.equal(rotation({ ...state, tasks: 4 }, "one", 1, { anchor: 1 }), "task limit");
  assert.equal(rotation(state, "one", 21_600_001, { anchor: 1 }), "idle limit");
  assert.equal(rotation(state, "different", 1, { anchor: 1 }), "context changed");
  assert.match(rotation({ ...state, failed: true }, "one", 1, { anchor: 1 })!, /interrupted/);
});

test("usage accounting preserves missing values, separates writes and checks the session", () => {
  const first = parseFirstRequest("INFO [local-other] API call #1: model=deepseek-v4.1-flash provider=opencode-go in=99 out=99\n" +
    "INFO [local-one] API call #1: model=deepseek-v4.1-flash provider=opencode-go in=30 out=9 cache=12/30 write=3", "local-one");
  assert.deepEqual(first, { ...blankUsage(), fresh: 15, cached: 12, written: 3, output: 9, modelCalls: 1, promptTokens: 30 });
  assert.equal(parseFirstRequest("INFO [local-one] API call #1: model=deepseek-v4.1-flash provider=opencode-go in=30 out=9", "local-one")?.cached, null);
  assert.equal(usageDelta(null, first, true), null);
  assert.deepEqual(usageDelta({ ...blankUsage(), modelCalls: 1, fresh: 5 }, { ...first!, modelCalls: 2 }, true),
    { ...blankUsage(), fresh: 10, modelCalls: 1 });
});

test("worker launcher resumes a domain, locks concurrent work, and rotates failed sessions without losing reviewed primers", async t => {
  const temp = realpathSync(mkdtempSync(join(tmpdir(), "force-domain-worker-")));
  t.after(() => rmSync(temp, { recursive: true, force: true }));
  const repo = join(temp, "project"), home = join(temp, "force"), hermes = join(temp, "hermes");
  for (const dir of [repo, home, join(hermes, "logs")]) mkdirSync(dir, { recursive: true });
  execFileSync("git", ["init", "-q", repo]);
  writeFileSync(join(repo, "dream_build.md"), "# Fixture\n\nStatus: APPROVED\n\nImplement behavior.\n");
  const spec = readSpec(repo)!;
  const project = projectId(repo);
  const plan = fixturePlan(spec);
  plan.phases[0].tasks = Array.from({ length: 8 }, (_, i) => ({ ...plan.phases[0].tasks[0], id: "T" + (i + 1) }));
  const planDir = planDirectory(project, spec.hash, home);
  mkdirSync(planDir, { recursive: true });
  writeFileSync(join(planDir, PLAN_FILE), JSON.stringify(plan));
  const hermesShim = join(temp, "hermes-cli");
  const fake = fileURLToPath(new URL("./fixtures/fake-lane-hermes.ts", import.meta.url));
  const quote = (value: string) => "'" + value.replaceAll("'", "'\\''") + "'";
  writeFileSync(hermesShim, "#!/bin/sh\nexec " + quote(process.execPath) + " --no-warnings " + quote(fake) + ' "$@"\n', { mode: 0o700 });
  const worker = fileURLToPath(new URL("../runtime/domain-worker.ts", import.meta.url));
  const validator = fileURLToPath(new URL("../runtime/check-plan.ts", import.meta.url));
  const db = new DatabaseSync(join(hermes, "state.db"));
  db.exec(`PRAGMA journal_mode=WAL;
    CREATE TABLE sessions(id TEXT PRIMARY KEY, cwd TEXT, model TEXT, billing_provider TEXT,
    input_tokens INT, cache_read_tokens INT, cache_write_tokens INT, output_tokens INT, reasoning_tokens INT,
    api_call_count INT, tool_call_count INT, model_config TEXT); ALTER TABLE sessions ADD COLUMN git_repo_root TEXT;`);
  // Fixture driver deliberately uses a schema with a compatible extra column.
  db.close();
  writeFileSync(join(hermes, "logs", "agent.log"), "");
  const env = { ...process.env, HERMES_HOME: hermes, FORCE_REPO: repo, FORCE_HOME_DIR: home,
    FORCE_NODE: process.execPath, FORCE_PLAN_VALIDATOR: validator, FORCE_SPEC_HASH: spec.hash,
    FORCE_PROJECT_ID: project, FORCE_WORKER_PROTOCOL: WORKER_PROTOCOL, FORCE_HERMES_BIN: hermesShim, FORCE_RUN_ID: "r-fixture", FORCE_CLIENT_PATH: process.env.PATH,
    FORCE_ENV_FORWARD: "FAKE_LANE_PAUSE,FAKE_LANE_RELEASE,FAKE_LANE_FAIL",
    ANTHROPIC_API_KEY: "invented-orchestrator-key", UNLISTED_SETTING: "invented-unlisted-value" };
  const runArgs = async (args: string[], extras: NodeJS.ProcessEnv = {}, onSpawn?: (pid: number) => void) => {
    const child = spawn(process.execPath, ["--no-warnings", worker, ...args], { cwd: repo, env: { ...env, ...extras }, stdio: ["ignore", "pipe", "pipe"] });
    if (onSpawn) onSpawn(child.pid!);
    let detail = "";
    child.stderr.on("data", chunk => { detail += chunk; });
    child.stdout.resume();
    return await new Promise<{ code: number | null; detail: string }>(resolve => child.once("close", code => resolve({ code, detail })));
  };
  const run = (task: number, domain?: string, more?: string, extras?: NodeJS.ProcessEnv) => {
    const brief = join(repo, task + ".md"), output = join(repo, task + ".out");
    writeFileSync(brief, metadata("T" + task, domain, more));
    return runArgs([brief, output], extras);
  };
  const root = laneRoot(home, project);
  const domain = "provider-streaming";
  mkdirSync(join(root, "locks", domain), { recursive: true });
  assert.equal((await run(1)).code, WORKER_PROTOCOL_EXIT);
  prepareWorkerProtocol(home, project, root, () => {});
  writeFileSync(join(repo, "1.out"), "preserved output");
  assert.equal((await run(1, domain, "", { FORCE_WORKER_PROTOCOL: "old" })).code, WORKER_PROTOCOL_EXIT);
  const blocked = await run(1);
  assert.equal(blocked.code, WORKER_LOCK_BLOCKED_EXIT, blocked.detail);
  assert.equal(workerBlock(root, spec.hash, "T1")?.reason, "legacy directory present");
  assert.equal(readFileSync(join(repo, "1.out"), "utf8"), "preserved output");
  assert.deepEqual(taskRecords(root), []);
  const registry = openRegistry(join(home, "force.db"));
  try {
    registry.upsertProject({ id: project, name: "fixture", path: repo, state: "ready",
      specHash: spec.hash, specStatus: spec.status, scanJson: "{}" });
    registry.recordApproval(project, spec.hash, "tester");
    assert.ok(acquireLock(registry, project, "r-fixture", "worker-fixture").ok);
    const report = workerMetrics(home, [registry.getProject(project)!], 0);
    assert.equal(report.blockedTasks[0].status, "Blocked");
    assert.equal(report.blockedTasks[0].task, "T1");
    assert.equal(report.laneLocks[0].ownership, "unknown");
    assert.equal(report.laneLocks[0].eligibility, "requires verified quiescence");
    const cli = fileURLToPath(new URL("../bin/force", import.meta.url));
    const recover = (...args: string[]) => execFileSync(process.execPath,
      ["--no-warnings", cli, "recover-worker", ...args, "T1"],
      { cwd: repo, encoding: "utf8", env: { ...process.env, FORCE_HOME: home }, stdio: ["ignore", "pipe", "pipe"] });
    assert.throws(() => recover("--dry-run"), (error: unknown) => {
      const failure = error as { status: number; stdout: string };
      assert.equal(failure.status, 1);
      assert.equal(JSON.parse(failure.stdout)[0].lane, domain);
      return true;
    });
    assert.throws(() => recover("--apply", "--legacy-quiesced"), /Wait for the active FORCE run/);
    const release = acquireLane(root, "abandoned", "T1");
    const locks = new DatabaseSync(join(root, "worker-locks.sqlite"));
    try {
      locks.exec("UPDATE leases SET owner = json_set(owner, '$.identity', 'prior process') WHERE name = 'abandoned'");
      assert.throws(() => recover("--apply", "--lane", "abandoned"), (error: unknown) => {
        const failure = error as { status: number; stdout: string };
        assert.equal(failure.status, 1);
        assert.equal(JSON.parse(failure.stdout)[0].locks.find((lock: { name: string }) => lock.name === "abandoned").state, "recovered");
        return true;
      });
    } finally {
      locks.close();
      release();
    }
  } finally {
    releaseLock(registry, project, "r-fixture");
    registry.close();
  }
  recoverWorkerLocks(root, [domain], true, true, "quiesced fixture");
  const first = await run(1);
  assert.equal(first.code, 0, first.detail);
  const firstRecord = taskRecords(root)[0];
  assert.equal(firstRecord.mode, "fresh");
  assert.equal(firstRecord.first?.written, 4);
  // Hermes receives only allowlisted variables and no web tools by default.
  assert.match(readFileSync(join(repo, "1.out"), "utf8"), /"tools":"terminal,file,code_execution,todo","leaked":\[\]/);
  execFileSync("git", ["-C", repo, "add", "dream_build.md"]);
  execFileSync("git", ["-C", repo, "-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "commit", "-qm", "Approved fixture"]);
  const head = execFileSync("git", ["-C", repo, "rev-parse", "HEAD"], { encoding: "utf8" }).trim();
  Object.assign(plan.phases[0].tasks[0], { state: "verified", commits: [head], evidence: ["Reviewed and tested"] });
  writeFileSync(join(planDir, PLAN_FILE), JSON.stringify(plan));
  writeFileSync(join(repo, "primer.md"), "Verified design and exact test entry point.");
  const promotion = await runArgs(["--primer", domain, "T1", join(repo, "primer.md")]);
  assert.equal(promotion.code, 0, promotion.detail);
  assert.equal(readRecord<Primer>(root, primerPath(spec.hash, domain))?.revision, 2);

  const pause = join(temp, "launched");
  const releaseBusy = join(temp, "release-launched");
  const busy = run(2, domain, "", { FAKE_LANE_PAUSE: pause, FAKE_LANE_RELEASE: releaseBusy });
  for (let i = 0; i < 3000 && !existsSync(pause); i++) await new Promise(resolve => setTimeout(resolve, 10));
  assert.ok(existsSync(pause), "resumed worker started");
  const [collision, parallel, independent] = await Promise.all([
    run(3), run(4, domain, "FORCE-Lane-Slot: 2\nFORCE-Parallel-Reason: disjoint files"), run(5, "persistence"),
  ]);
  assert.equal(collision.code, WORKER_LOCK_BLOCKED_EXIT, collision.detail);
  assert.match(collision.detail, /^BLOCKED: worker lock contention/);
  assert.equal(workerBlock(root, spec.hash, "T3")?.lockName, domain);
  assert.ok(!taskRecords(root).some(row => row.task === "T3"), "contention cannot claim the owner’s session");
  assert.ok(!existsSync(join(repo, "3.out")), "contention cannot create a worker output");
  assert.equal(parallel.code, 0, parallel.detail);
  assert.equal(independent.code, 0, independent.detail);
  writeFileSync(releaseBusy, "");
  const second = await busy;
  assert.equal(second.code, 0, second.detail);
  const resumed = taskRecords(root).find(row => row.task === "T2")!;
  assert.equal(resumed.mode, "resumed");
  assert.equal(resumed.session, firstRecord.session);
  assert.equal(resumed.usage?.fresh, 35);
  assert.equal(resumed.prompt.stableHash, firstRecord.prompt.stableHash);
  assert.doesNotMatch(readFileSync(join(repo, "2.out"), "utf8"), /Verified design and exact test entry point/);

  const failure = await run(6, domain, "", { FAKE_LANE_FAIL: "1" });
  assert.equal(failure.code, 12, failure.detail);
  const next = await run(7);
  assert.equal(next.code, 0, next.detail);
  const recovered = taskRecords(root).find(row => row.task === "T7")!;
  assert.notEqual(recovered.session, firstRecord.session);
  assert.equal(recovered.mode, "fresh");
  assert.match(recovered.rotation!, /failed or was interrupted/);
  assert.match(readFileSync(join(repo, "7.out"), "utf8"), /Verified design and exact test entry point/);
  for (const task of [1, 2, 4, 5, 6, 7]) {
    assert.match(readFileSync(join(repo, task + ".out"), "utf8"), /"effort":"low"/);
    assert.equal(taskRecords(root).find(row => row.task === "T" + task)?.hermesEffort, "low");
  }
  const overridden = await run(8, domain, "", { DS_REASONING: "high" });
  assert.equal(overridden.code, 0, overridden.detail);
  const manual = taskRecords(root).find(row => row.task === "T8");
  assert.equal(manual?.session, recovered.session);
  assert.equal(manual?.hermesEffort, "high");
  assert.match(readFileSync(join(repo, "8.out"), "utf8"), /"effort":"high"/);
  assert.equal(savePrimer(root, "b".repeat(64), domain, "New approval", null).revision, 1);
  for (const signal of ["SIGTERM", "SIGKILL", "parent exit"] as const) {
    const ready = join(temp, "signal-" + signal), resume = join(temp, "release-" + signal);
    const parent = signal === "parent exit" ? spawn("/bin/sleep", ["30"]) : null;
    const parentExit = parent ? once(parent, "exit") : null;
    let workerPid = 0;
    const attempt = runArgs([join(repo, "8.md"), join(repo, "8.out")],
      { FAKE_LANE_PAUSE: ready, FAKE_LANE_RELEASE: resume, FORCE_LAUNCH_PID: parent?.pid?.toString() },
      pid => { workerPid = pid; });
    for (let i = 0; i < 3000 && !existsSync(ready); i++) await new Promise(resolve => setTimeout(resolve, 10));
    assert.ok(existsSync(ready));
    if (parent) {
      parent.kill("SIGKILL");
      await parentExit;
    } else {
      process.kill(workerPid, signal as NodeJS.Signals);
    }
    if (signal === "SIGKILL") {
      const collision = await run(8);
      assert.match(collision.detail, /busy/, "the detached child still owns the task");
      writeFileSync(resume, "");
    }
    const ended = await attempt;
    assert.equal(ended.code, signal === "SIGKILL" ? null : 130, ended.detail);
    const name = "task--" + hashText("T8").slice(0, 24);
    for (let i = 0; i < 200 &&
      recoverWorkerLocks(root, [name], false, false, "")[0].state === "active or ownership unproven"; i++) {
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    const retry = await run(8);
    assert.equal(retry.code, 0, retry.detail);
    assert.match(taskRecords(root).find(row => row.task === "T8")!.rotation!, /interrupted/);
  }
  const release = acquireLane(root, domain);
  assert.throws(() => acquireLane(root, domain), /busy/);
  release();
});
