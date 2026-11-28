import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, realpathSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  TransitionError,
  openRegistry,
  openRegistryReadOnly,
  type Registry,
} from "../src/core/registry.ts";

function tempHome(): { home: string; cleanup: () => void } {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "force-registry-")));
  const previous = process.env.FORCE_HOME;
  process.env.FORCE_HOME = home;
  return {
    home,
    cleanup: () => {
      if (previous === undefined) {
        delete process.env.FORCE_HOME;
      } else {
        process.env.FORCE_HOME = previous;
      }
      rmSync(home, { recursive: true, force: true });
    },
  };
}

function seedProject(reg: Registry, id = "p1", name = "demo"): void {
  reg.upsertProject({ id, name, path: `/repos/${id}` });
}

function userVersion(file: string): number {
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    const row = db.prepare("PRAGMA user_version").get() as { user_version: number };
    return Number(row.user_version);
  } finally {
    db.close();
  }
}

function count(reg: Registry, table: "transitions" | "projects" | "approvals" | "collector_errors"): number {
  const row = reg.prepare(`SELECT count(*) AS n FROM ${table}`).get() as { n: number };
  return Number(row.n);
}

test("openRegistry creates force.db under FORCE_HOME and migrates to v2 once", () => {
  const { home, cleanup } = tempHome();
  const file = join(home, "force.db");
  try {
    const first = openRegistry();
    first.close();
    assert.equal(existsSync(file), true);
    assert.equal(userVersion(file), 2);

    const second = openRegistry();
    second.close();
    assert.equal(userVersion(file), 2);

    const ro = openRegistryReadOnly();
    try {
      assert.equal(ro.listProjects().length, 0);
    } finally {
      ro.close();
    }
  } finally {
    cleanup();
  }
});

test("the db file is chmod 0600", () => {
  const { home, cleanup } = tempHome();
  try {
    const reg = openRegistry();
    try {
      assert.equal(statSync(join(home, "force.db")).mode & 0o777, 0o600);
    } finally {
      reg.close();
    }
  } finally {
    cleanup();
  }
});

test("an illegal transition throws and a legal one writes a transitions row", () => {
  const { home, cleanup } = tempHome();
  try {
    const reg = openRegistry();
    try {
      seedProject(reg);
      assert.throws(() => reg.setState("p1", "completed"), TransitionError);
      assert.equal(reg.getProject("p1")?.state, "initialized");
      assert.equal(count(reg, "transitions"), 0);

      const moved = reg.setState("p1", "awaiting_approval", "spec found");
      assert.equal(moved.state, "awaiting_approval");
      assert.equal(count(reg, "transitions"), 1);

      const row = reg
        .prepare("SELECT project_id AS projectId, from_state AS fromState, to_state AS toState, reason FROM transitions")
        .get() as { projectId: string; fromState: string; toState: string; reason: string };
      assert.equal(row.projectId, "p1");
      assert.equal(row.fromState, "initialized");
      assert.equal(row.toState, "awaiting_approval");
      assert.equal(row.reason, "spec found");

      // Same-state moves are no-ops and write no row.
      reg.setState("p1", "awaiting_approval");
      assert.equal(count(reg, "transitions"), 1);
    } finally {
      reg.close();
    }
  } finally {
    cleanup();
  }
});

test("approvals are unique per (project, spec hash)", () => {
  const { home, cleanup } = tempHome();
  try {
    const reg = openRegistry();
    try {
      seedProject(reg);
      reg.recordApproval("p1", "abc123", "alice");
      reg.recordApproval("p1", "abc123", "bob");
      assert.equal(count(reg, "approvals"), 1);
      assert.equal(reg.getApproval("p1", "abc123")?.approvedBy, "alice");
      reg.recordApproval("p1", "def456", "bob");
      assert.equal(count(reg, "approvals"), 2);
      assert.equal(reg.getApproval("p1", "def456")?.approvedBy, "bob");
      assert.equal(reg.getApproval("p1", "nope"), undefined);
    } finally {
      reg.close();
    }
  } finally {
    cleanup();
  }
});

test("collector_errors keeps only the latest 500 rows", () => {
  const { home, cleanup } = tempHome();
  try {
    const reg = openRegistry();
    try {
      for (let i = 0; i < 505; i += 1) {
        reg.addCollectorError("hermes", `error ${i}`);
      }
      assert.equal(count(reg, "collector_errors"), 500);
      const oldest = reg
        .prepare("SELECT message FROM collector_errors ORDER BY id ASC LIMIT 1")
        .get() as { message: string };
      const newest = reg
        .prepare("SELECT message FROM collector_errors ORDER BY id DESC LIMIT 1")
        .get() as { message: string };
      assert.equal(oldest.message, "error 5");
      assert.equal(newest.message, "error 504");
    } finally {
      reg.close();
    }
  } finally {
    cleanup();
  }
});

test("injection-shaped values are stored verbatim", () => {
  const { home, cleanup } = tempHome();
  try {
    const reg = openRegistry();
    try {
      const name = "x'); DROP TABLE projects;--";
      reg.upsertProject({ id: "p1", name, path: "/repos/evil" });
      assert.equal(reg.getProject("p1")?.name, name);
      assert.equal(count(reg, "projects"), 1);

      const byPath = reg.getProjectByPath("/repos/evil");
      assert.equal(byPath?.name, name);
      assert.equal(reg.listProjects().length, 1);
    } finally {
      reg.close();
    }
  } finally {
    cleanup();
  }
});
