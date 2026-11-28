import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { acquireLock, lockHolder, releaseLock } from "../src/core/lock.ts";
import { openRegistry, type Registry } from "../src/core/registry.ts";

async function sleeper(): Promise<ChildProcess> {
  const child = spawn("sleep", ["30"], { stdio: "ignore" });
  await once(child, "spawn");
  return child;
}

async function kill(child: ChildProcess): Promise<void> {
  child.kill("SIGKILL");
  await once(child, "exit");
}

function withRegistry(fn: (reg: Registry) => Promise<void>): () => Promise<void> {
  return async () => {
    const home = realpathSync(mkdtempSync(join(tmpdir(), "force-lock-")));
    const previous = process.env.FORCE_HOME;
    process.env.FORCE_HOME = home;
    const reg = openRegistry();
    try {
      reg.upsertProject({ id: "p1", name: "demo", path: "/repos/demo" });
      await fn(reg);
    } finally {
      reg.close();
      if (previous === undefined) {
        delete process.env.FORCE_HOME;
      } else {
        process.env.FORCE_HOME = previous;
      }
      rmSync(home, { recursive: true, force: true });
    }
  };
}

test(
  "a lock held by a live pid blocks a second acquire, and a dead pid is reclaimed as stale",
  withRegistry(async (reg) => {
    const child = await sleeper();
    try {
      const pid = child.pid;
      assert.ok(pid !== undefined);

      const first = acquireLock(reg, "p1", "run-1", "claude", pid);
      assert.equal(first.ok, true);
      assert.equal(first.holder.pid, pid);

      const second = acquireLock(reg, "p1", "run-2", "codex", process.pid);
      assert.equal(second.ok, false);
      assert.equal(second.holder.runId, "run-1");
      assert.equal(second.holder.pid, pid);
      assert.equal(second.holder.alive, true);

      await kill(child);

      const third = acquireLock(reg, "p1", "run-3", "codex", process.pid);
      assert.equal(third.ok, true);
      if (!third.ok) throw new Error("expected the stale lock to be reclaimed");
      assert.equal(third.stale, true);
      assert.equal(third.holder.runId, "run-3");

      const holder = lockHolder(reg, "p1");
      assert.equal(holder?.runId, "run-3");
      assert.equal(holder?.alive, true);
    } finally {
      if (child.exitCode === null && child.signalCode === null) {
        await kill(child);
      }
    }
  }),
);

test(
  "releaseLock with the wrong run id is a no-op",
  withRegistry(async (reg) => {
    const child = await sleeper();
    try {
      const pid = child.pid;
      assert.ok(pid !== undefined);
      const acquired = acquireLock(reg, "p1", "run-1", "claude", pid);
      assert.equal(acquired.ok, true);

      assert.equal(releaseLock(reg, "p1", "run-other"), false);
      assert.equal(lockHolder(reg, "p1")?.runId, "run-1");

      assert.equal(releaseLock(reg, "p1", "run-1"), true);
      assert.equal(lockHolder(reg, "p1"), undefined);
    } finally {
      if (child.exitCode === null && child.signalCode === null) {
        await kill(child);
      }
    }
  }),
);

test("lockHolder is undefined when no lock is held", () => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "force-lock-")));
  const previous = process.env.FORCE_HOME;
  process.env.FORCE_HOME = home;
  const reg = openRegistry();
  try {
    reg.upsertProject({ id: "p1", name: "demo", path: "/repos/demo" });
    assert.equal(lockHolder(reg, "p1"), undefined);
  } finally {
    reg.close();
    if (previous === undefined) {
      delete process.env.FORCE_HOME;
    } else {
      process.env.FORCE_HOME = previous;
    }
    rmSync(home, { recursive: true, force: true });
  }
});
