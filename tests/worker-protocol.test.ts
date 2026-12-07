import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { acquireLane, recoverWorkerLocks } from "../src/core/workerLock.ts";
import { prepareWorkerProtocol, requireWorkerProtocol, workerProtocolReady, WORKER_PROTOCOL } from "../src/core/workerProtocol.ts";

test("migration preserves snapshots and fences historical launchers before enabling SQLite workers", t => {
  const home = mkdtempSync(join(tmpdir(), "force-protocol-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const project = "880b5d32b8ed";
  const root = join(home, "domain-workers", project);
  const dir = join(home, "runs", "r-legacy", "plan-tools", "worker");
  const launcher = join(dir, "run-worker.sh");
  const environment = "export FORCE_PROJECT_ID='" + project + "'\nprintf launched\n";
  const script = '#!/bin/bash\nsource "$(dirname "$0")/worker.env"\n';
  mkdirSync(dir, { recursive: true });
  writeFileSync(launcher, script);
  writeFileSync(join(dir, "worker.env"), environment);
  mkdirSync(join(root, "locks", "sqlite-persistence"), { recursive: true });
  assert.throws(() => prepareWorkerProtocol(home, project, root), /maintenance required/);
  assert.equal(spawnSync("/bin/bash", [launcher], { encoding: "utf8" }).stdout, "launched");

  let checks = 0;
  assert.throws(() => prepareWorkerProtocol(home, project, root, () => {
    if (++checks === 2) throw new Error("interrupted before activation");
  }), /interrupted/);
  assert.equal(workerProtocolReady(root), false);
  assert.throws(() => requireWorkerProtocol(root, WORKER_PROTOCOL), /Incompatible/);
  assert.equal(readFileSync(launcher, "utf8"), script);
  assert.equal(readFileSync(join(dir, "worker.env.historical"), "utf8"), environment);

  prepareWorkerProtocol(home, project, root, () => {});
  requireWorkerProtocol(root, WORKER_PROTOCOL);
  assert.equal(recoverWorkerLocks(root, ["sqlite-persistence"], true, true, "")[0].state, "recovered");
  const releaseTask = acquireLane(root, "task--example");
  const releaseLane = acquireLane(root, "sqlite-persistence");
  const historical = spawnSync("/bin/bash", [launcher], { encoding: "utf8" });
  assert.equal(historical.status, 78);
  assert.match(historical.stderr, /Incompatible historical/);
  for (const name of ["sqlite-persistence", "task--example", "previously-idle"]) {
    const legacyAcquisition = spawnSync(process.execPath, ["-e",
      'const fs = require("node:fs"); fs.mkdirSync(process.argv[1], {recursive:true}); fs.mkdirSync(process.argv[2]);',
      join(root, "locks"), join(root, "locks", name)]);
    assert.notEqual(legacyAcquisition.status, 0);
  }
  releaseLane();
  releaseTask();
});
