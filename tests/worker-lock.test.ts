import assert from "node:assert/strict";
import { test } from "node:test";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { acquireLane, recoverWorkerLocks } from "../src/core/workerLock.ts";

test("worker lock recovery distinguishes expired heartbeat, PID reuse, reboot and corrupt metadata", t => {
  const root = mkdtempSync(join(tmpdir(), "force-worker-lock-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  acquireLane(root, "task-lock", "T1");
  const db = new DatabaseSync(join(root, "worker-locks.sqlite"));
  t.after(() => db.close());
  const read = () => (db.prepare("SELECT owner FROM leases WHERE name = 'task-lock'").get() as { owner: string }).owner;
  const replace = (raw: string) => db.prepare("UPDATE leases SET owner = ? WHERE name = 'task-lock'").run(raw);
  const owner = JSON.parse(read());
  replace(JSON.stringify({ ...owner, heartbeat: 1 }));
  assert.throws(() => acquireLane(root, "task-lock"), /busy/);
  assert.equal(recoverWorkerLocks(root, ["task-lock"], true, false, "")[0].ownership, "live");
  replace("{missing");
  assert.equal(recoverWorkerLocks(root, ["task-lock"], true, false, "")[0].state, "active or ownership unproven");
  assert.equal(read(), "{missing");
  for (const patch of [{ identity: "old start time" }, { boot: "prior boot" }]) {
    replace(JSON.stringify({ ...owner, ...patch }));
    assert.equal(recoverWorkerLocks(root, ["task-lock"], false, false, "")[0].state, "recoverable");
    assert.deepEqual(JSON.parse(read()), { ...owner, ...patch });
    const release = acquireLane(root, "task-lock");
    assert.notEqual(JSON.parse(read()).token, owner.token);
    release();
    db.prepare("INSERT INTO leases VALUES (?, ?)").run("task-lock", JSON.stringify(owner));
  }
  assert.equal((db.prepare("SELECT count(*) AS count FROM recoveries").get() as { count: number }).count, 2);
});

test("two processes contend for the same abandoned task after SIGKILL", async t => {
  const root = mkdtempSync(join(tmpdir(), "force-worker-race-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const url = new URL("../src/core/workerLock.ts", import.meta.url).href;
  const code = `import { acquireLane } from ${JSON.stringify(url)};
    try { const release = acquireLane(process.argv[1], "task-lock", "T1");
      process.send("acquired");
      process.on("message", () => { release(); process.exit(0); });
    } catch (error) { process.send(error.message); process.disconnect(); }`;
  const worker = () => {
    const child = spawn(process.execPath, ["--no-warnings", "--input-type=module", "-e", code, root],
      { stdio: ["ignore", "ignore", "inherit", "ipc"] });
    t.after(() => { child.kill("SIGKILL"); });
    return { child, result: once(child, "message"), exit: once(child, "exit") };
  };
  const dead = worker();
  assert.equal((await dead.result)[0], "acquired");
  assert.equal(recoverWorkerLocks(root, ["task-lock"], true, false, "")[0].ownership, "live");
  dead.child.kill("SIGKILL");
  await dead.exit;
  assert.equal(recoverWorkerLocks(root, ["task-lock"], false, false, "")[0].ownership, "terminated");
  const recover = spawn(process.execPath, ["--no-warnings", "--input-type=module", "-e",
    `import { recoverWorkerLocks } from ${JSON.stringify(url)};
    recoverWorkerLocks(process.argv[1], ["task-lock"], true, false, "concurrent recovery");`, root]);
  const recovered = once(recover, "exit");
  const contenders = [worker(), worker()];
  const results = await Promise.all(contenders.map(item => item.result));
  assert.equal(results.filter(([message]) => message === "acquired").length, 1);
  assert.match(String(results.find(([message]) => message !== "acquired")?.[0]), /busy/);
  assert.deepEqual(await recovered, [0, null]);
  contenders[results.findIndex(([message]) => message === "acquired")].child.send("release");
  await Promise.all(contenders.map(item => item.exit));
  assert.equal(recoverWorkerLocks(root, ["task-lock"], false, false, "")[0].state, "unlocked");
});

test("maintainer dry-run leaves an ownerless legacy lock and archives it on apply", t => {
  const root = mkdtempSync(join(tmpdir(), "force-worker-legacy-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, "locks", "task-lock"), { recursive: true });
  const inspect = (apply: boolean, legacy: boolean) => recoverWorkerLocks(root, ["task-lock"], apply, legacy, "pending T1")[0].state;
  assert.equal(inspect(false, false), "legacy lock requires maintainer review");
  assert.equal(inspect(false, true), "recoverable legacy lock");
  assert.throws(() => acquireLane(root, "task-lock"), /busy/);
  assert.equal(inspect(true, true), "recovered");
  assert.equal(inspect(false, true), "unlocked");
  acquireLane(root, "task-lock")();
});


test("mixed registries preserve live leases and keep unknown legacy entries blocked", t => {
  const root = mkdtempSync(join(tmpdir(), "force-worker-mixed-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const release = acquireLane(root, "shared", "T1");
  const legacy = join(root, "locks", "shared");
  mkdirSync(legacy, { recursive: true });
  const inspect = () => recoverWorkerLocks(root, ["shared"], true, true, "");
  assert.deepEqual(inspect().map(row => [row.source, row.ownership, row.eligibility]),
    [["legacy", "unknown", "ineligible"], ["current", "live", "ineligible"]]);
  release();
  writeFileSync(join(legacy, "unknown.json"), "{}");
  assert.equal(inspect()[0].eligibility, "ineligible");
  assert.deepEqual(readdirSync(legacy), ["unknown.json"]);
});

test("an interrupted mixed recovery preserves its legacy archive and rolls back SQLite", t => {
  const root = mkdtempSync(join(tmpdir(), "force-worker-archive-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  acquireLane(root, "shared", "T1");
  const db = new DatabaseSync(join(root, "worker-locks.sqlite"));
  t.after(() => db.close());
  const owner = (db.prepare("SELECT owner FROM leases").get() as { owner: string }).owner;
  db.prepare("UPDATE leases SET owner = ?").run(JSON.stringify({ ...JSON.parse(owner), identity: "exited" }));
  mkdirSync(join(root, "locks", "shared"), { recursive: true });
  db.exec("CREATE TRIGGER interrupt_recovery BEFORE DELETE ON leases BEGIN SELECT RAISE(ABORT, 'interrupted'); END");
  assert.throws(() => recoverWorkerLocks(root, ["shared"], true, true, "fixture"), /interrupted/);
  assert.equal(readdirSync(join(root, "recovered-locks")).length, 1);
  assert.equal((db.prepare("SELECT count(*) AS count FROM recoveries").get() as { count: number }).count, 0);
  assert.equal(recoverWorkerLocks(root, ["shared"], false, false, "")[0].state, "recoverable");

  db.exec("DROP TRIGGER interrupt_recovery");
  assert.equal(recoverWorkerLocks(root, ["shared"], true, true, "fixture")[0].state, "recovered");
  assert.equal(recoverWorkerLocks(root, ["shared"], true, true, "fixture")[0].state, "unlocked");
  assert.equal(readdirSync(join(root, "recovered-locks")).length, 1);
  assert.equal((db.prepare("SELECT count(*) AS count FROM recoveries").get() as { count: number }).count, 1);
  assert.equal((db.prepare("PRAGMA integrity_check").get() as { integrity_check: string }).integrity_check, "ok");
});
