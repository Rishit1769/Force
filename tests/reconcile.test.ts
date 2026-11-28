import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { openRegistry, type Registry } from "../src/core/registry.ts";
import { reconcile, renderRecovery } from "../src/core/reconcile.ts";
import { readSpec } from "../src/core/spec.ts";

function tempDir(prefix: string): string {
  return realpathSync(mkdtempSync(join(tmpdir(), prefix)));
}

function git(repo: string, args: string[]): string {
  return execFileSync("git", ["-C", repo, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
}

function initRepo(repo: string): void {
  git(repo, ["init", "-q"]);
  git(repo, ["symbolic-ref", "HEAD", "refs/heads/main"]);
  git(repo, ["config", "user.email", "test@example.com"]);
  git(repo, ["config", "user.name", "Test"]);
}

function write(repo: string, rel: string, text: string): void {
  const parts = rel.split("/");
  if (parts.length > 1) mkdirSync(join(repo, ...parts.slice(0, -1)), { recursive: true });
  writeFileSync(join(repo, rel), text);
}

const SPEC = [
  "# Demo spec",
  "",
  "**Status:** APPROVED",
  "",
  "## 12. Development phases",
  "",
  "| Phase | Goal | Exit criteria |",
  "|---|---|---|",
  "| P1 | scaffold | green |",
  "| P2 | core | green |",
  "",
  "## 14. Acceptance criteria",
  "",
  "| ID | Given / When / Then | Verified by |",
  "|---|---|---|",
  "| AC-1 | init works | t1 |",
  "| AC-2 | status works | t2 |",
  "",
  "## 15. Testing",
  "",
  "Run `pnpm test`.",
  "",
].join("\n");

const PROGRESS = [
  "# PROGRESS",
  "",
  "| Phase | Status | Briefs | Verified by |",
  "|---|---|---|---|",
  "| P1 scaffold | DONE | b1 | ok |",
  "| P2 core | DONE | b2 | pending |",
  "",
  "AC-1 is covered by tests/init.test.ts.",
  "",
].join("\n");

function openDb(file: string): DatabaseSync {
  return new DatabaseSync(file);
}

test("reconcile reports git state, phases, AC evidence and active workers", () => {
  const root = tempDir("force-reconcile-");
  const repo = join(root, "repo");
  const home = join(root, "hermes");
  const lanes = join(root, "lanes");
  const dbFile = join(root, "force.db");
  mkdirSync(repo, { recursive: true });
  mkdirSync(home, { recursive: true });
  mkdirSync(lanes, { recursive: true });

  let reg: Registry | null = null;
  try {
    initRepo(repo);
    write(repo, "dream_build.md", SPEC);
    write(repo, "PROGRESS.md", PROGRESS);
    git(repo, ["add", "-A"]);
    git(repo, ["commit", "-q", "-m", "init spec and progress"]);
    git(repo, ["commit", "-q", "--allow-empty", "-m", "P1 scaffold complete"]);

    // untracked dirty file
    write(repo, "notes.txt", "scratch\n");

    // an out file without EXIT= and one that finished
    write(repo, "docs/review/runs/w1.out", "worker still going\n");
    write(repo, "docs/review/runs/done.out", "all good\nEXIT=0\n");

    // a lane lock for this repo plus one for another repo
    mkdirSync(join(lanes, "feature.lock"));
    writeFileSync(join(lanes, "feature.env"), `ROOT=${repo}\nSESSION=s-lane\n`);
    mkdirSync(join(lanes, "other.lock"));
    writeFileSync(join(lanes, "other.env"), "ROOT=/somewhere/else\n");

    reg = openRegistry(dbFile);
    reg.upsertProject({ id: "p1", name: "demo", path: repo });
    const spec = readSpec(repo);
    assert.ok(spec !== null);
    reg.recordApproval("p1", spec.hash, "tester");
    reg.insertRun({
      id: "r1",
      projectId: "p1",
      orchestrator: "claude",
      promptKind: "start",
      sessionId: "sess-old",
      startedAt: "2020-01-01T00:00:00.000Z",
    });
    reg.updateRun("r1", {
      endedAt: "2020-01-01T01:00:00.000Z",
      exitCode: 1,
      endState: "failed",
    });

    const hermesDb = openDb(join(home, "state.db"));
    hermesDb.exec(
      "CREATE TABLE sessions (id TEXT PRIMARY KEY, started_at REAL, ended_at REAL, cwd TEXT, git_repo_root TEXT)",
    );
    const nowSec = Date.now() / 1000;
    hermesDb
      .prepare("INSERT INTO sessions VALUES (?, ?, ?, ?, ?)")
      .run("s-open", nowSec - 600, null, "/workspace", null);
    hermesDb
      .prepare("INSERT INTO sessions VALUES (?, ?, ?, ?, ?)")
      .run("s-closed", nowSec - 600, nowSec - 60, repo, repo);
    hermesDb
      .prepare("INSERT INTO sessions VALUES (?, ?, ?, ?, ?)")
      .run("s-old", nowSec - 8 * 3600, null, repo, repo);
    hermesDb.close();

    // A live project gateway (this test process stands in for it) makes the signals "active".
    writeFileSync(join(home, "gateway_state.json"), JSON.stringify({ pid: process.pid, gateway_state: "running" }));
    const report = reconcile({ repo, projectId: "p1", reg, hermesHome: home, lanesDir: lanes });
    // With the gateway down the same signals are orphans of an interrupted run, not blockers.
    writeFileSync(join(home, "gateway_state.json"), JSON.stringify({ pid: process.pid, gateway_state: "stopped" }));
    const down = reconcile({ repo, projectId: "p1", reg, hermesHome: home, lanesDir: lanes });
    assert.equal(down.activeWorkers.length, 0);
    assert.ok(down.orphanedWorkers.length >= 1, JSON.stringify(down.orphanedWorkers));

    assert.equal(report.specHashOk, true);
    assert.equal(report.specHash, spec.hash);
    assert.equal(report.approvedHash, spec.hash);
    assert.equal(report.git.branch, "main");
    assert.ok(typeof report.git.head === "string" && report.git.head.length === 40);
    assert.ok(report.git.dirty.includes("notes.txt"), JSON.stringify(report.git.dirty));

    const p1 = report.phases.find((phase) => phase.id === "P1");
    const p2 = report.phases.find((phase) => phase.id === "P2");
    assert.deepEqual(p1, { id: "P1", status: "DONE", matchedCommit: true });
    assert.deepEqual(p2, { id: "P2", status: "DONE", matchedCommit: false });
    assert.ok(report.mismatches.some((line) => line.includes("P2")), JSON.stringify(report.mismatches));
    assert.ok(report.mismatches.every((line) => !line.includes("P1:")), JSON.stringify(report.mismatches));

    assert.deepEqual(report.acVerified, []);
    assert.deepEqual(report.acPending, ["AC-1", "AC-2"]);

    const kinds = report.activeWorkers.map((worker) => worker.kind);
    assert.ok(kinds.includes("out_without_exit"), JSON.stringify(report.activeWorkers));
    assert.ok(kinds.includes("lane_lock"), JSON.stringify(report.activeWorkers));
    assert.ok(kinds.includes("hermes_session"), JSON.stringify(report.activeWorkers));
    assert.equal(kinds.filter((kind) => kind === "out_without_exit").length, 1);
    assert.equal(kinds.filter((kind) => kind === "lane_lock").length, 1);
    assert.equal(kinds.filter((kind) => kind === "hermes_session").length, 1);
    assert.ok(report.activeWorkers.some((worker) => worker.detail.includes("s-open")));

    assert.deepEqual(report.lastRun, {
      id: "r1",
      orchestrator: "claude",
      endState: "failed",
      exitCode: 1,
      sessionId: "sess-old",
    });

    const rendered = renderRecovery(report);
    assert.ok(rendered.length <= 3000, `report was ${rendered.length} chars`);
    assert.match(rendered, /P2/);
    assert.match(rendered, /notes\.txt/);
  } finally {
    reg?.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test("PROGRESS phase rows may carry a description after the id", () => {
  const root = tempDir("force-reconcile-phases-");
  const repo = join(root, "repo");
  const home = join(root, "hermes");
  const dbFile = join(root, "force.db");
  mkdirSync(repo, { recursive: true });
  mkdirSync(home, { recursive: true });
  let reg: Registry | null = null;
  try {
    initRepo(repo);
    write(repo, "dream_build.md", SPEC);
    write(
      repo,
      "PROGRESS.md",
      ["# PROGRESS", "", "| Phase | Status |", "|---|---|", "| P2 scaffold | DONE |", "| P3x | DONE |", ""].join("\n"),
    );
    reg = openRegistry(dbFile);
    reg.upsertProject({ id: "p1", name: "demo", path: repo });

    const report = reconcile({ repo, projectId: "p1", reg, hermesHome: home });

    // `P2 scaffold` parses to P2; `P3x` is not a phase id at all.
    assert.deepEqual(
      report.phases.map((phase) => phase.id),
      ["P2"],
    );
    assert.equal(report.phases[0].status, "DONE");
  } finally {
    reg?.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test("reconcile tolerates an empty repo and missing db", () => {
  const root = tempDir("force-reconcile-empty-");
  const repo = join(root, "repo");
  const home = join(root, "hermes");
  const dbFile = join(root, "force.db");
  mkdirSync(repo, { recursive: true });
  mkdirSync(home, { recursive: true });
  let reg: Registry | null = null;
  try {
    initRepo(repo);
    reg = openRegistry(dbFile);
    reg.upsertProject({ id: "p1", name: "demo", path: repo });

    const report = reconcile({ repo, projectId: "p1", reg, hermesHome: home, lanesDir: join(root, "none") });

    assert.equal(report.git.head, null);
    assert.equal(report.git.branch, null);
    assert.deepEqual(report.git.dirty, []);
    assert.deepEqual(report.phases, []);
    assert.deepEqual(report.mismatches, []);
    assert.deepEqual(report.acVerified, []);
    assert.deepEqual(report.acPending, []);
    assert.deepEqual(report.activeWorkers, []);
    assert.equal(report.lastRun, null);
    assert.equal(report.specHash, null);
    assert.equal(report.specHashOk, false);
    assert.equal(typeof renderRecovery(report), "string");
  } finally {
    reg?.close();
    rmSync(root, { recursive: true, force: true });
  }
});
