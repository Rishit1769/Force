import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { gitActivity } from "../src/core/collectors/git.ts";
import { systemHealth } from "../src/core/collectors/health.ts";
import {
  sessionToolCalls,
  workerSessions,
} from "../src/core/collectors/hermes.ts";
import { lanes, parseLaneEnv } from "../src/core/collectors/lanes.ts";
import { homeLogs, logRedactor, runLogs, tail } from "../src/core/collectors/logs.ts";
import {
  briefs,
  pairTasks,
  progressRows,
  runOuts,
  tasks,
} from "../src/core/collectors/progress.ts";
import { tokensByDay, usageWindows } from "../src/core/collectors/usage.ts";
import { openRegistry, type Project } from "../src/core/registry.ts";

function temp(prefix: string): string {
  return realpathSync(mkdtempSync(join(tmpdir(), prefix)));
}

function cleanup(t: { after: (fn: () => void) => void }, ...dirs: string[]): void {
  t.after(() => {
    for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
  });
}

function makeSessionsDb(file: string): void {
  const db = new DatabaseSync(file);
  db.exec(`
    CREATE TABLE sessions (
      id TEXT PRIMARY KEY,
      model TEXT,
      billing_provider TEXT,
      started_at TEXT,
      ended_at TEXT,
      end_reason TEXT,
      message_count INTEGER,
      tool_call_count INTEGER,
      api_call_count INTEGER,
      input_tokens INTEGER,
      output_tokens INTEGER,
      cache_read_tokens INTEGER,
      reasoning_tokens INTEGER,
      cwd TEXT,
      git_repo_root TEXT,
      title TEXT
    );
    CREATE TABLE messages (
      id INTEGER PRIMARY KEY,
      session_id TEXT,
      tool_calls TEXT,
      timestamp TEXT
    );
  `);
  db.prepare(
    `INSERT INTO sessions VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
  ).run(
    "local-aaaaaaaa",
    "deepseek-v4.1-flash",
    "opencode-go",
    "2026-01-02T03:04:05.000Z",
    "2026-01-02T03:14:05.000Z",
    "done",
    12,
    4,
    9,
    100,
    200,
    300,
    40,
    "/repo",
    "/repo",
    "P1 core",
  );
  db.prepare("INSERT INTO messages (session_id, tool_calls, timestamp) VALUES (?,?,?)").run(
    "local-aaaaaaaa",
    JSON.stringify([{ name: "terminal", arguments: "SECRET-ARGS" }]),
    "2026-01-02T03:05:00.000Z",
  );
  db.prepare("INSERT INTO messages (session_id, tool_calls, timestamp) VALUES (?,?,?)").run(
    "local-aaaaaaaa",
    JSON.stringify([{ function: { name: "read_file" } }]),
    "2026-01-02T03:06:00.000Z",
  );
  db.close();
}

test("workerSessions reads real rows and reports missing sources", (t) => {
  const dir = temp("force-cap-");
  cleanup(t, dir);
  const dbFile = join(dir, "state.db");
  makeSessionsDb(dbFile);

  const src = workerSessions(dir);
  assert.equal(src.available, true);
  if (!src.available) return;
  assert.equal(src.data.length, 1);
  assert.equal(src.data[0].provider, "opencode-go");
  assert.equal(src.data[0].inputTokens, 100);
  assert.equal(src.data[0].cwd, "/repo");
  assert.equal(src.stale, true, "fixture timestamp is old");

  const missing = workerSessions(join(dir, "nope"));
  assert.equal(missing.available, false);
});

/** Hermes stores session times as epoch seconds (REAL), not ISO text. */
function makeEpochSessionsDb(file: string): void {
  const db = new DatabaseSync(file);
  db.exec(`
    CREATE TABLE sessions (
      id TEXT PRIMARY KEY,
      model TEXT,
      started_at REAL,
      ended_at REAL,
      end_reason TEXT,
      cwd TEXT
    );
    CREATE TABLE messages (
      id INTEGER PRIMARY KEY,
      session_id TEXT,
      tool_calls TEXT,
      timestamp REAL
    );
  `);
  db.prepare("INSERT INTO sessions VALUES (?,?,?,?,?,?)").run(
    "local-b31a3cd0",
    "deepseek-v4.1-flash",
    1795885341.755,
    1795885400.0,
    "done",
    "/repo",
  );
  db.prepare("INSERT INTO sessions VALUES (?,?,?,?,?,?)").run(
    "local-52534559",
    "deepseek-v4.1-flash",
    1795885500.5,
    null,
    null,
    "/repo",
  );
  db.prepare("INSERT INTO messages (session_id, tool_calls, timestamp) VALUES (?,?,?)").run(
    "local-b31a3cd0",
    JSON.stringify([{ name: "terminal" }]),
    1795885390.25,
  );
  db.close();
}

test("workerSessions normalizes epoch-second times to ISO and adds durationSec", (t) => {
  const dir = temp("force-epoch-");
  cleanup(t, dir);
  makeEpochSessionsDb(join(dir, "state.db"));

  const src = workerSessions(dir);
  assert.equal(src.available, true);
  if (!src.available) return;
  const closed = src.data.find((session) => session.id === "local-b31a3cd0");
  assert.equal(closed?.startedAt, new Date(1795885341.755 * 1000).toISOString());
  assert.equal(closed?.endedAt, new Date(1795885400.0 * 1000).toISOString());
  assert.equal(closed?.durationSec, 58.2);

  const open = src.data.find((session) => session.id === "local-52534559");
  assert.equal(open?.startedAt, new Date(1795885500.5 * 1000).toISOString());
  assert.equal(open?.endedAt, null);
  assert.equal(open?.durationSec, null);

  const calls = sessionToolCalls(dir, "local-b31a3cd0");
  assert.equal(calls.available, true);
  if (calls.available) {
    assert.equal(calls.data[0]?.at, new Date(1795885390.25 * 1000).toISOString());
  }
});

test("sessionToolCalls returns names only, never arguments", (t) => {
  const dir = temp("force-tools-");
  cleanup(t, dir);
  makeSessionsDb(join(dir, "state.db"));
  const src = sessionToolCalls(dir, "local-aaaaaaaa");
  assert.equal(src.available, true);
  if (!src.available) return;
  assert.deepEqual(src.data.map((call) => call.name), ["terminal", "read_file"]);
  assert.equal(JSON.stringify(src.data).includes("SECRET-ARGS"), false);

  const missing = sessionToolCalls(dir, "local-none");
  assert.equal(missing.available, true);
  if (missing.available) assert.equal(missing.data.length, 0);
  assert.equal(sessionToolCalls(join(dir, "nope"), "x").available, false);
});

test("lane env is parsed as text and filtered to registered roots", (t) => {
  const root = temp("force-lanes-");
  cleanup(t, root);
  const repo = join(root, "repo");
  const other = join(root, "other");
  mkdirSync(repo);
  mkdirSync(other);
  const dir = join(root, "lanes");
  mkdirSync(dir);
  writeFileSync(
    join(dir, "one.env"),
    ["LANE=one", "SESSION=local-abcdef12", "TASKS=2/4", "LAST=2026-01-01 00:00:00", "FAILED=0", `ROOT=${repo}`].join("\n"),
  );
  mkdirSync(join(dir, "one.lock"));
  writeFileSync(
    join(dir, "two.env"),
    ["SESSION=local-deadbeef", "FAILED=1", `ROOT=${other}`].join("\n"),
  );
  assert.deepEqual(parseLaneEnv('A="x y"\n# c\nB=1\n'), { A: "x y", B: "1" });

  const src = lanes([repo], dir);
  assert.equal(src.available, true);
  if (!src.available) return;
  assert.equal(src.data.length, 1);
  assert.equal(src.data[0].key, "one");
  assert.equal(src.data[0].session, "local-abcdef12");
  assert.equal(src.data[0].locked, true);
  assert.equal(src.data[0].failed, false);
  assert.equal(lanes([repo], join(root, "missing")).available, false);
});

test("progress rows, out parsing and strict brief↔out pairing", (t) => {
  const repo = temp("force-progress-");
  cleanup(t, repo);
  mkdirSync(join(repo, "docs/review/briefs"), { recursive: true });
  mkdirSync(join(repo, "docs/review/runs"), { recursive: true });
  writeFileSync(
    join(repo, "PROGRESS.md"),
    "| Phase | Status | Briefs |\n|---|---|---|\n| P1 | DONE | p1 |\n",
  );
  writeFileSync(join(repo, "docs/review/briefs/p3a-core-files.md"), "# brief\n");
  writeFileSync(join(repo, "docs/review/briefs/p4.md"), "# p4\n");
  writeFileSync(
    join(repo, "docs/review/runs/p3a-core-files.out"),
    "working\nEXIT=0\nsession_id: local-abcdef12\n",
  );
  writeFileSync(join(repo, "docs/review/runs/p3a.out"), "EXIT=7\n");
  writeFileSync(join(repo, "docs/review/runs/p4-other.out"), "EXIT=1\n");

  const progress = progressRows(repo);
  assert.equal(progress.available, true);
  if (progress.available) {
    assert.deepEqual(progress.data[1].cells, ["P1", "DONE", "p1"]);
  }

  const outs = runOuts(repo);
  assert.equal(outs.available, true);
  if (!outs.available) return;
  const p3a = outs.data.find((out) => out.name === "p3a-core-files.out");
  assert.equal(p3a?.exit, 0);
  assert.equal(p3a?.sessionId, "local-abcdef12");

  const briefSrc = briefs(repo);
  assert.equal(briefSrc.available, true);
  if (!briefSrc.available) return;
  const pairs = pairTasks(briefSrc.data, outs.data);
  const core = pairs.find((pair) => pair.brief.name === "p3a-core-files.md");
  assert.equal(core?.out?.name, "p3a-core-files.out", "exact basename wins");
  const p4 = pairs.find((pair) => pair.brief.name === "p4.md");
  assert.equal(p4?.out, null, "p4-other is not a dash prefix of p4");

  const all = tasks(repo);
  assert.equal(all.available, true);

  const empty = temp("force-empty-progress-");
  cleanup(t, empty);
  assert.equal(runOuts(empty).available, false);
  assert.equal(briefs(empty).available, false);
  assert.equal(progressRows(empty).available, false);
});

test("runOuts accepts .log/.txt worker outputs and pairs them case-insensitively", (t) => {
  const repo = temp("force-runlog-");
  cleanup(t, repo);
  mkdirSync(join(repo, "docs/review/briefs"), { recursive: true });
  mkdirSync(join(repo, "docs/review/runs"), { recursive: true });
  writeFileSync(join(repo, "docs/review/briefs/p1.md"), "# p1\n");
  writeFileSync(join(repo, "docs/review/briefs/p2-notes.md"), "# p2\n");
  writeFileSync(join(repo, "docs/review/briefs/P4.md"), "# p4\n");
  writeFileSync(
    join(repo, "docs/review/runs/p1.log"),
    "working\nEXIT=0\nsession_id: local-b31a3cd0\n",
  );
  writeFileSync(join(repo, "docs/review/runs/p2.txt"), "crashed\nEXIT=-1\n");
  writeFileSync(join(repo, "docs/review/runs/p4.log"), "EXIT=0\n");
  writeFileSync(join(repo, "docs/review/runs/run-ds.sh"), "#!/bin/sh\necho EXIT=0\n");
  writeFileSync(join(repo, "docs/review/runs/notes.md"), "EXIT=0\n");
  writeFileSync(join(repo, "docs/review/runs/real.out"), "EXIT=0\n");
  symlinkSync(
    join(repo, "docs/review/runs/real.out"),
    join(repo, "docs/review/runs/link.out"),
  );

  const outs = runOuts(repo);
  assert.equal(outs.available, true);
  if (!outs.available) return;
  assert.deepEqual(
    outs.data.map((out) => out.name),
    ["p1.log", "p2.txt", "p4.log", "real.out"],
    "log/txt listed, run-ds.sh/.md/symlink ignored",
  );
  const p1 = outs.data.find((out) => out.name === "p1.log");
  assert.equal(p1?.exit, 0);
  assert.equal(p1?.sessionId, "local-b31a3cd0");
  assert.equal(outs.data.find((out) => out.name === "p2.txt")?.exit, -1);

  const briefSrc = briefs(repo);
  assert.equal(briefSrc.available, true);
  if (!briefSrc.available) return;
  const pairs = pairTasks(briefSrc.data, outs.data);
  assert.equal(pairs.find((pair) => pair.brief.name === "p1.md")?.out?.name, "p1.log");
  assert.equal(
    pairs.find((pair) => pair.brief.name === "p2-notes.md")?.out?.name,
    "p2.txt",
    "out basename is a dash-delimited prefix of the brief",
  );
  assert.equal(pairs.find((pair) => pair.brief.name === "P4.md")?.out?.name, "p4.log");
});

test("gitActivity reads log, branch and dirty files", (t) => {
  const repo = temp("force-git-");
  cleanup(t, repo);
  execFileSync("git", ["init", "-q", repo], { stdio: "ignore" });
  writeFileSync(join(repo, "a.txt"), "one\n");
  execFileSync("git", ["-C", repo, "add", "."], { stdio: "ignore" });
  execFileSync(
    "git",
    ["-C", repo, "-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-qm", "P1 core"],
    { stdio: "ignore" },
  );
  writeFileSync(join(repo, "b.txt"), "two\n");

  const src = gitActivity(repo);
  assert.equal(src.available, true);
  if (!src.available) return;
  assert.equal(src.data.log.length, 1);
  assert.equal(src.data.log[0].subject, "P1 core");
  assert.ok(src.data.dirtyCount >= 1);
  assert.equal(src.data.phases[0].phase, "P1");

  const plain = temp("force-not-git-");
  cleanup(t, plain);
  assert.equal(gitActivity(plain).available, false);
});

test("usage collectors report missing sources without inventing values", (t) => {
  const dir = temp("force-usage-");
  cleanup(t, dir);
  const home = join(dir, "home");
  mkdirSync(home);
  const db = new DatabaseSync(join(home, "state.db"));
  db.exec(
    `CREATE TABLE sessions (started_at TEXT, input_tokens INTEGER, output_tokens INTEGER,
      cache_read_tokens INTEGER, reasoning_tokens INTEGER);`,
  );
  db.prepare("INSERT INTO sessions VALUES (?,?,?,?,?)").run(
    "2026-01-03T10:00:00.000Z",
    10,
    20,
    30,
    40,
  );
  db.prepare("INSERT INTO sessions VALUES (?,?,?,?,?)").run(
    "2026-01-03T11:00:00.000Z",
    1,
    2,
    3,
    4,
  );
  db.close();

  const tokens = tokensByDay([home, join(dir, "missing")]);
  assert.equal(tokens.available, true);
  if (tokens.available) {
    assert.equal(tokens.data.label, "tokens (not quota)");
    assert.deepEqual(tokens.data.days[0], {
      date: "2026-01-03",
      input: 11,
      output: 22,
      cacheRead: 33,
      reasoning: 44,
    });
  }
  assert.equal(tokensByDay([join(dir, "missing")]).available, false);

  const usage = usageWindows({ bin: join(dir, "no-hermes") });
  assert.equal(usage.available, false);
});

test("logs are tailed and every string passes through the redactor", (t) => {
  const forceHome = temp("force-logs-");
  cleanup(t, forceHome);
  const id = "abc123def456";
  const home = join(forceHome, "hermes/projects", id);
  mkdirSync(home, { recursive: true });
  const secret = "Zx9Qw8Er7Ty6Ui5Op4";
  writeFileSync(join(home, ".env"), `OPENCODE_GO_API_KEY=${secret}\n`, { mode: 0o600 });
  const runDir = join(forceHome, "runs", "r-20260101000000-abcdef");
  mkdirSync(runDir, { recursive: true });
  writeFileSync(
    join(runDir, "events.jsonl"),
    `${JSON.stringify({ at: "2026-01-01", line: `leaked ${secret} here` })}\n`,
  );
  const redact = logRedactor(forceHome, [id]);
  const src = runLogs(forceHome, "r-20260101000000-abcdef", redact);
  assert.equal(src.available, true);
  if (!src.available) return;
  assert.equal((src.data.events ?? "").includes(secret), false);
  assert.ok((src.data.events ?? "").includes("[REDACTED]"));

  const missing = homeLogs(join(forceHome, "nope"), redact);
  assert.equal(missing.available, false);

  const file = join(forceHome, "tail.txt");
  writeFileSync(file, "0123456789");
  assert.equal(tail(file, 4), "6789");
  assert.equal(tail(join(forceHome, "missing"), 4), null);
});

test("systemHealth reads versions, db size and stale locks", (t) => {
  const forceHome = temp("force-health-");
  const repo = temp("force-health-repo-");
  cleanup(t, forceHome, repo);
  const reg = openRegistry(join(forceHome, "force.db"));
  const project: Project = reg.upsertProject({
    id: "abc123def456",
    name: "demo",
    path: repo,
    state: "ready",
  });
  reg.prepare(
    "INSERT INTO locks (project_id, run_id, pid, orchestrator, acquired_at) VALUES (?,?,?,?,?)",
  ).run(project.id, null, 999_999, "claude", "2026-01-01T00:00:00.000Z");
  reg.close();

  const readOnly = openRegistry(join(forceHome, "force.db"));
  const src = systemHealth({ forceHome, registry: readOnly, projects: [project] });
  readOnly.close();
  assert.equal(src.available, true);
  if (!src.available) return;
  assert.equal(src.data.forceDbSize !== null && src.data.forceDbSize > 0, true);
  assert.equal(src.data.staleLocks.length, 1);
  assert.equal(src.data.versions.length, 5);
  assert.equal(src.data.execution, "local host");
  assert.equal(src.data.isolation, false);
  assert.equal(src.data.projects.length, 1);
  assert.equal(src.data.mainEnvPresent, existsSync(join(process.env.HOME ?? "", ".hermes/.env")));
});

test("a worker exit marker is read from the end of a large output", (t) => {
  const repo = temp("force-large-output-");
  t.after(() => rmSync(repo, { recursive: true, force: true }));
  const folder = join(repo, "docs", "review", "runs");
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, "long.out"), "worker output\n".repeat(105_000) + "session_id: local-abc123\nEXIT=7\n");
  const result = runOuts(repo);
  assert.ok(result.available);
  assert.equal(result.data[0].exit, 7);
  assert.equal(result.data[0].sessionId, "local-abc123");
});
