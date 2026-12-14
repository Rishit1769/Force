import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn as realSpawn, type ChildProcess, type SpawnOptions } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir, homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { cmdLaunch, type LaunchDeps, type LaunchIo } from "../src/cli/launch.ts";
import { laneRoot, recordWorkerBlock } from "../src/core/workerLanes.ts";
import { prepareWorkerProtocol } from "../src/core/workerProtocol.ts";
import { WORKER_LOCK_BLOCKED_EXIT } from "../src/core/workerLock.ts";
import { lockHolder } from "../src/core/lock.ts";
import { projectId } from "../src/core/paths.ts";
import type { RecoveryReport } from "../src/core/reconcile.ts";
import { openRegistry, type ProjectState, type Registry } from "../src/core/registry.ts";
import { fixturePlan } from "./fixtures/plan.ts";
import { PLAN_FILE, planDirectory } from "../src/core/plan.ts";
import { readSpec } from "../src/core/spec.ts";

const FIXTURES = join(dirname(fileURLToPath(import.meta.url)), "fixtures", "orch");

const SPEC = [
  "# Demo spec",
  "",
  "**Status:** APPROVED (by tester, 2026-01-01)",
  "",
  "## 12. Development phases",
  "",
  "| Phase | Goal | Exit criteria |",
  "|---|---|---|",
  "| P1 | scaffold | green |",
  "",
  "## 14. Acceptance criteria",
  "",
  "| ID | Given / When / Then | Verified by |",
  "|---|---|---|",
  "| AC-1 | it works | t1 |",
  "",
  "## 15. Testing",
  "",
  "Run `pnpm test`.",
  "",
].join("\n");

interface Ctx {
  home: string;
  repo: string;
  id: string;
  projectHome: string;
  specHash: string;
  restore: () => void;
}

interface Spawned {
  command: string;
  args: string[];
  options: SpawnOptions;
}

function setup(options: { state?: ProjectState; approve?: boolean; spec?: string } = {}): Ctx {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "force-launch-home-")));
  const repo = realpathSync(mkdtempSync(join(tmpdir(), "force-launch-repo-")));
  execFileSync("git", ["init", "-q", repo], { stdio: "ignore" });
  writeFileSync(join(repo, "dream_build.md"), options.spec ?? SPEC);
  writeFileSync(join(repo, "PROGRESS.md"), "# PROGRESS\n");
  const previous = process.env.FORCE_HOME;
  process.env.FORCE_HOME = home;
  const id = projectId(repo);
  const spec = readSpec(repo);
  if (spec === null) throw new Error("fixture spec is unreadable");
  const reg = openRegistry();
  try {
    reg.upsertProject({
      id,
      name: "demo",
      path: repo,
      state: options.state ?? "ready",
      specHash: spec.hash,
      specStatus: spec.status,
      scanJson: "{}",
    });
    if (options.approve !== false) reg.recordApproval(id, spec.hash, "tester");
  } finally {
    reg.close();
  }
  const projectHome = join(home, "hermes", "projects", id);
  mkdirSync(projectHome, { recursive: true, mode: 0o700 });
  return {
    home,
    repo,
    id,
    projectHome,
    specHash: spec.hash,
    restore: () => {
      if (previous === undefined) delete process.env.FORCE_HOME;
      else process.env.FORCE_HOME = previous;
      rmSync(home, { recursive: true, force: true });
      rmSync(repo, { recursive: true, force: true });
    },
  };
}

function withRegistry<T>(fn: (reg: Registry) => T): T {
  const reg = openRegistry();
  try {
    return fn(reg);
  } finally {
    reg.close();
  }
}

function stateOf(ctx: Ctx): ProjectState | undefined {
  return withRegistry((reg) => reg.getProject(ctx.id)?.state);
}

function emptyReport(over: Partial<RecoveryReport> = {}): RecoveryReport {
  return {
    specHashOk: true,
    specHash: "abc",
    approvedHash: "abc",
    git: { head: null, branch: null, dirty: [], commitsSinceLastRun: [] },
    phases: [],
    mismatches: [],
    acVerified: [],
    acPending: [],
    activeWorkers: [],
    orphanedWorkers: [],
    lastRun: null,
    ...over,
  };
}

function baseDeps(ctx: Ctx, onStop: () => void): Partial<LaunchDeps> {
  return {
    runCheck: () => ({ status: 0, output: "" }),
    usage: () => ({ windows: [] }),
    which: () => "/usr/bin/fake",
    reconcile: () => emptyReport(),
    guardianIntervalMs: 10_000,
    killGraceMs: 10,
  };
}

interface LaunchResult {
  code: number;
  stdout: string;
  stderr: string;
  spawned: Spawned[];
  stops: number;
}

async function launch(
  ctx: Ctx,
  orch: "claude" | "codex",
  args: string[],
  options: {
    deps?: Partial<LaunchDeps>;
    env?: NodeJS.ProcessEnv;
    skipSpawn?: boolean;
    beforeSpawn?: (env: NodeJS.ProcessEnv) => void;
  } = {},
): Promise<LaunchResult> {
  const out: string[] = [];
  const err: string[] = [];
  const spawned: Spawned[] = [];
  let stops = 0;
  const deps: Partial<LaunchDeps> = { ...baseDeps(ctx, () => (stops += 1)), ...options.deps };
  const script = join(FIXTURES, orch === "codex" ? "fake-codex.ts" : "fake-claude.ts");
  const spawn = (command: string, argv: string[], spawnOptions: SpawnOptions): ChildProcess => {
    spawned.push({ command, args: argv, options: spawnOptions });
    if (options.skipSpawn === true) throw new Error("spawn must not be called");
    options.beforeSpawn?.(spawnOptions.env as NodeJS.ProcessEnv);
    return realSpawn(process.execPath, ["--no-warnings", script], {
      cwd: spawnOptions.cwd,
      env: { ...(spawnOptions.env as NodeJS.ProcessEnv), ...options.env, FAKE_IS_RESUME: argv.includes("resume") ? "1" : "0" },
      stdio: ["pipe", "pipe", "pipe"],
    }) as ChildProcess;
  };
  const io: LaunchIo = {
    stdout: {
      write: (chunk: string) => {
        out.push(chunk);
        return true;
      },
    },
    stderr: {
      write: (chunk: string) => {
        err.push(chunk);
        return true;
      },
    },
    stdinIsTTY: false,
    stdoutIsTTY: false,
    readLine: async () => "",
    env: { ...process.env, HERMES_HOME: ctx.projectHome, FORCE_EXECUTION_MODE: "unattended", ...options.env },
    cwd: ctx.repo,
    spawn,
    now: () => Date.now(),
    deps,
  };
  const code = await cmdLaunch(orch, args, io);
  return { code, stdout: out.join(""), stderr: err.join(""), spawned, stops };
}

function runDirOf(ctx: Ctx): string {
  const dirs = readdirSync(join(ctx.home, "runs"));
  assert.ok(dirs.length >= 1);
  return join(ctx.home, "runs", withRegistry(reg => reg.latestRun(ctx.id))!.id);
}

test("an unapproved spec refuses before anything spawns", async () => {
  const ctx = setup({ approve: false, state: "awaiting_approval" });
  try {
    const r = await launch(ctx, "claude", [], { skipSpawn: true });
    assert.equal(r.code, 3);
    assert.equal(
      r.stderr,
      "dream_build.md is not approved. Set Status to APPROVED and run force init in a terminal.\n",
    );
    assert.equal(r.spawned.length, 0);
  } finally {
    ctx.restore();
  }
});

test("a changed spec hash refuses and returns to awaiting_approval", async () => {
  const ctx = setup();
  try {
    writeFileSync(join(ctx.repo, "dream_build.md"), `${SPEC}\n<!-- edited after approval -->\n`);
    const next = readSpec(ctx.repo);
    assert.ok(next !== null);
    const r = await launch(ctx, "claude", [], { skipSpawn: true });
    assert.equal(r.code, 3);
    assert.equal(
      r.stderr,
      `dream_build.md changed since approval (hash ${ctx.specHash.slice(0, 8)} → ${next.hash.slice(0, 8)}). Re-approve with force init.\n`,
    );
    assert.equal(stateOf(ctx), "awaiting_approval");
    assert.equal(r.spawned.length, 0);
  } finally {
    ctx.restore();
  }
});

test("a lock held by a live pid refuses", async () => {
  const ctx = setup();
  try {
    const since = "2026-01-01T00:00:00.000Z";
    withRegistry((reg) =>
      reg
        .prepare(
          "INSERT INTO locks (project_id, run_id, pid, orchestrator, acquired_at) VALUES (?, ?, ?, ?, ?)",
        )
        .run(ctx.id, "r-other", process.pid, "codex", since),
    );
    const r = await launch(ctx, "claude", [], { skipSpawn: true });
    assert.equal(r.code, 3);
    assert.equal(r.stderr, `${ctx.repo} is locked by codex pid ${process.pid} since ${since}.\n`);
    assert.equal(r.spawned.length, 0);
  } finally {
    ctx.restore();
  }
});

test("claude argv is exact and the child env is pinned", async () => {
  const ctx = setup();
  try {
    const r = await launch(ctx, "claude", []);
    assert.equal(r.spawned.length, 3);
    const { command, args, options } = r.spawned[0];
    assert.equal(command, "claude");
    const runDir = options.env!.FORCE_RUN_DIR!;
    assert.match(basename(runDir), /^r-\d{14}-[0-9a-f]{6}$/);
    assert.match(args[args.length - 1], /^[0-9a-f-]{36}$/);
    assert.deepEqual(args, [
      "-p",
      "--model",
      "claude-opus-5-5",
      "--effort",
      "low",
      "--output-format",
      "stream-json",
      "--verbose",
      "--permission-mode",
      "bypassPermissions",
      "--append-system-prompt-file",
      join(runDir, "prompt.md"),
      "--session-id",
      args[args.length - 1],
    ]);
    const env = options.env as NodeJS.ProcessEnv;
    assert.equal(env.HERMES_HOME, ctx.projectHome);
    assert.equal(env.DS_REASONING, "low");
    assert.equal(env.FORCE_PROJECT_ID, ctx.id);
    assert.equal(env.FORCE_SPEC_HASH, ctx.specHash);
    assert.equal(env.FORCE_PLAN_VALIDATOR, join(runDir, "plan-tools", "runtime", "check-plan.ts"));
    assert.ok(existsSync(env.FORCE_PLAN_VALIDATOR!));
    assert.equal(env.FORCE_RUN_DIR, runDir);
    assert.equal(env.FORCE_REPO, ctx.repo);
    assert.equal(env.FORCE_HOME_DIR, ctx.home);
    assert.equal(env.FORCE_GATEWAY_PID, undefined);
    assert.equal(env.FORCE_WORKER_RUNNER, join(runDir, "plan-tools", "worker", "run-worker.sh"));
    assert.ok(existsSync(env.FORCE_WORKER_RUNNER!));
    const runtime = JSON.parse(readFileSync(join(runDir, "runtime.json"), "utf8"));
    assert.equal(runtime.projectId, ctx.id);
    assert.equal(runtime.isolation, false);
    assert.equal(runtime.workerEffort, "low");
    assert.match(readFileSync(join(runDir, "prompt.md"), "utf8"), /OpenCode Go with low reasoning/);
    assert.equal(runtime.hermesHome, env.HERMES_HOME);
    assert.equal(options.cwd, ctx.repo);
    assert.equal(existsSync(join(runDir, "claude-settings.json")), false);
    assert.equal(existsSync(join(runDir, "prompt.md")), true);
  } finally {
    ctx.restore();
  }
});


test("launch upgrades the exact old FORCE runner, backs it up, and validates the per-run launcher", async () => {
  const ctx = setup();
  try {
    const dir = join(ctx.repo, "docs", "review", "runs");
    mkdirSync(dir, { recursive: true });
    const runner = join(dir, "run-ds.sh");
    const legacy = [
      "#!/bin/bash",
      "# FORCE-generated. Runs one DeepSeek worker via ds in the isolated FORCE runtime.",
      'cd "' + ctx.repo + '"',
      'ds "$(cat "$1")" > "$2" 2>&1',
      'echo "EXIT=$?" >> "$2"',
      "",
    ].join("\n");
    writeFileSync(runner, legacy, { mode: 0o755 });
    const run = await launch(ctx, "codex", []);
    const verifiedLauncher = run.spawned[0].options.env!.FORCE_WORKER_RUNNER!;
    assert.match(readFileSync(verifiedLauncher, "utf8"), /worker.env/);
    assert.match(readFileSync(runner, "utf8"), /worker runner v3/);
    const backups = join(ctx.home, "backups", ctx.id);
    assert.equal(readFileSync(join(backups, readdirSync(backups)[0]), "utf8"), legacy);
    assert.ok(readFileSync(join(run.spawned[0].options.env!.FORCE_RUN_DIR!, "prompt.md"), "utf8").includes(verifiedLauncher));
  } finally {
    ctx.restore();
  }
});


test("a custom project runner is preserved and never selected for preflight", async () => {
  const ctx = setup();
  try {
    const dir = join(ctx.repo, "docs", "review", "runs");
    mkdirSync(dir, { recursive: true });
    const custom = join(dir, "run-ds.sh");
    writeFileSync(custom, "#!/bin/bash\nexit 82\n");
    const run = await launch(ctx, "codex", []);
    assert.equal(readFileSync(custom, "utf8"), "#!/bin/bash\nexit 82\n");
    assert.notEqual(run.spawned[0].options.env?.FORCE_WORKER_RUNNER, custom);
  } finally {
    ctx.restore();
  }
});

test("codex argv uses explicit host execution and pinned model", async () => {
  const ctx = setup();
  try {
    const r = await launch(ctx, "codex", []);
    assert.equal(r.spawned.length, 3);
    const { command, args, options } = r.spawned[0];
    assert.equal(command, "codex");
    assert.equal(options.env?.DS_REASONING, "low");
    assert.match(readFileSync(join(options.env!.FORCE_RUN_DIR!, "prompt.md"), "utf8"), /OpenCode Go with low reasoning/);
    assert.equal(args[0], "exec");
    assert.ok(!args.includes("dslab"));
    assert.ok(args.includes(ctx.repo));
    assert.ok(args.includes("danger-full-access"));
    assert.ok(args.includes('model_reasoning_effort="low"'));
    assert.ok(args.includes("gpt-6.2-sol"));
    assert.ok(args.includes("--skip-git-repo-check"));
    assert.ok(args.includes("--json"));
    assert.ok(args.includes("-o"));
    assert.ok(!args.includes(`default_permissions="force"`));
    assert.equal(args[args.length - 1], "-");
    assert.ok(args.includes("-s"));
    assert.ok(!args.includes("--sandbox"));
  } finally {
    ctx.restore();
  }
});

test("claude gets configured MCP servers through --mcp-config", async () => {
  const ctx = setup();
  try {
    writeFileSync(join(ctx.home, "config.json"), JSON.stringify({
      mcp: { servers: { executor: { command: "executor", args: ["mcp"] } } },
    }));
    const r = await launch(ctx, "claude", []);
    const { args, options } = r.spawned[0];
    const runDir = options.env!.FORCE_RUN_DIR!;
    const index = args.indexOf("--mcp-config");
    assert.ok(index > 0);
    assert.equal(args[index - 1], "--verbose");
    assert.equal(args[index + 1], join(runDir, "mcp.json"));
    assert.deepEqual(JSON.parse(readFileSync(args[index + 1], "utf8")), {
      mcpServers: { executor: { type: "stdio", command: "executor", args: ["mcp"] } },
    });
    const runtime = JSON.parse(readFileSync(join(runDir, "runtime.json"), "utf8"));
    assert.deepEqual(runtime.mcpServers, ["executor"]);
    assert.ok(r.stdout.includes("MCP servers: executor."));
  } finally {
    ctx.restore();
  }
});

test("codex gets configured MCP servers through -c mcp_servers options", async () => {
  const ctx = setup();
  try {
    writeFileSync(join(ctx.home, "config.json"), JSON.stringify({
      mcp: { servers: { executor: { command: "executor", args: ["mcp"] } } },
    }));
    const r = await launch(ctx, "codex", []);
    const { args, options } = r.spawned[0];
    const command = 'mcp_servers.executor.command="executor"';
    const serverArgs = 'mcp_servers.executor.args=["mcp"]';
    for (const option of [command, serverArgs]) {
      assert.ok(args.includes(option), option);
      assert.equal(args[args.indexOf(option) - 1], "-c");
      assert.ok(args.indexOf(option) < args.indexOf("-C"), option);
    }
    assert.ok(!args.includes("--mcp-config"));
    const runDir = options.env!.FORCE_RUN_DIR!;
    assert.equal(existsSync(join(runDir, "mcp.json")), false);
    const runtime = JSON.parse(readFileSync(join(runDir, "runtime.json"), "utf8"));
    assert.deepEqual(runtime.mcpServers, ["executor"]);
  } finally {
    ctx.restore();
  }
});

test("events are redacted to disk and the session id is stored", async () => {
  const ctx = setup();
  try {
    const secret = "s3cr3t-value-abc123";
    writeFileSync(join(ctx.projectHome, ".env"), `OPENCODE_GO_API_KEY=${secret}\n`, { mode: 0o600 });
    const r = await launch(ctx, "claude", [], {
      env: { FAKE_SECRET: secret, FAKE_SESSION: "sess-fake-redact", FAKE_STDERR: "1" },
    });
    assert.equal(r.spawned.length, 3);
    const runDir = runDirOf(ctx);
    const events = readFileSync(join(runDir, "events.jsonl"), "utf8");
    assert.ok(events.length > 0);
    assert.ok(!events.includes(secret));
    assert.ok(events.includes("[REDACTED]"));
    const stderrLog = readFileSync(join(runDir, "stderr.log"), "utf8");
    assert.ok(!stderrLog.includes(secret));
    assert.equal(withRegistry((reg) => reg.latestRun(ctx.id)?.sessionId), "sess-fake-redact");
    assert.ok(r.stdout.includes("[claude] init session=sess-fake-redact"));
    assert.ok(r.stdout.includes("[claude] run: echo [REDACTED]"));
    assert.ok(!r.stdout.includes(secret));
  } finally {
    ctx.restore();
  }
});

function writePlan(ctx: Ctx, completed: boolean): string {
  const git = (...args: string[]): string => execFileSync("git", ["-C", ctx.repo, ...args], { encoding: "utf8" }).trim();
  git("add", "dream_build.md", "PROGRESS.md");
  git("-c", "user.name=FORCE tests", "-c", "user.email=force@example.invalid", "commit", "-qm", "Implemented fixture");
  const spec = readSpec(ctx.repo)!;
  const dir = planDirectory(ctx.id, spec.hash, ctx.home);
  mkdirSync(dir, { recursive: true });
  const plan = fixturePlan(spec, completed ? git("rev-parse", "HEAD") : undefined);
  const path = join(dir, PLAN_FILE);
  writeFileSync(path, JSON.stringify(plan));
  return path;
}

test("passing independent host checks record completion for the committed revision and unchanged specification", async () => {
  const ctx = setup();
  try {
    writePlan(ctx, true);
    let checkedCommand = "";
    const r = await launch(ctx, "claude", [], {
      env: { FAKE_PERMISSION_DENIED: "1" },
      deps: {
        runCheck: (options) => {
          checkedCommand = options.command;
          return { status: 0 };
        },
      },
    });
    assert.equal(r.code, 0);
    assert.equal(stateOf(ctx), "completed");
    assert.equal(checkedCommand, "pnpm test");
    const receipt = withRegistry((reg) => reg.getCompletion(ctx.id, ctx.specHash));
    assert.deepEqual(receipt?.checkIds, ["suite"]);
    assert.equal(readSpec(ctx.repo)?.hash, ctx.specHash);
    assert.equal(readSpec(ctx.repo)?.statusApproved, true);
    const repeated = await launch(ctx, "codex", [], { skipSpawn: true });
    assert.equal(repeated.code, 0);
    assert.equal(repeated.spawned.length, 0);
  } finally {
    ctx.restore();
  }
});


test("failed independent verification starts a correction run", async () => {
  const ctx = setup();
  try {
    writePlan(ctx, true);
    let attempts = 0;
    const run = await launch(ctx, "codex", [], {
      deps: {
        runCheck: () => ++attempts === 1
          ? { status: 9, output: "node: bad option" }
          : { status: 0 },
      },
    });
    assert.equal(run.code, 0);
    assert.equal(stateOf(ctx), "completed");
    assert.equal(run.spawned.length, 2);
    assert.match(run.stdout, /Recoverable error or incomplete work. Resuming/);
    const runs = withRegistry((reg) => reg.listRuns(ctx.id));
    assert.deepEqual(runs.map((entry) => entry.endState).sort(), ["completed", "failed"]);
  } finally {
    ctx.restore();
  }
});

test("COMPLETE text or a missing plan cannot start verification", async () => {
  const ctx = setup();
  try {
    const run = await launch(ctx, "claude", [], {
      env: { FAKE_PROGRESS: "complete" },
      deps: { runCheck: () => assert.fail("verification without a plan") },
    });
    assert.equal(run.code, 1);
    assert.equal(stateOf(ctx), "interrupted");
    assert.equal(withRegistry((reg) => reg.getCompletion(ctx.id, ctx.specHash)), null);
  } finally {
    ctx.restore();
  }
});

test("a second orchestrator can verify a plan persisted before interruption", async () => {
  const ctx = setup();
  try {
    const path = writePlan(ctx, false);
    const first = await launch(ctx, "claude", []);
    assert.equal(first.code, 1);
    assert.equal(stateOf(ctx), "interrupted");

    const spec = readSpec(ctx.repo)!;
    const head = execFileSync("git", ["-C", ctx.repo, "rev-parse", "HEAD"], { encoding: "utf8" }).trim();
    writeFileSync(path, JSON.stringify(fixturePlan(spec, head)));
    const second = await launch(ctx, "codex", []);
    assert.equal(second.code, 0);
    assert.ok(!second.spawned[0].args.includes("resume"));
    const runDir = second.spawned[0].options.env?.FORCE_RUN_DIR!;
    assert.match(readFileSync(join(runDir, "prompt.md"), "utf8"), /At launch the plan was valid/);
    assert.equal(withRegistry((reg) => reg.latestRun(ctx.id)?.orchestrator), "codex");
  } finally {
    ctx.restore();
  }
});

test("approved spec changed during verification invalidates completion", async () => {
  const ctx = setup();
  try {
    writePlan(ctx, true);
    const run = await launch(ctx, "claude", [], {
      deps: { runCheck: () => {
        writeFileSync(join(ctx.repo, "dream_build.md"), SPEC + "\nEdited requirements.\n");
        return { status: 0 };
      } },
    });
    assert.equal(run.code, 1);
    assert.equal(stateOf(ctx), "awaiting_approval");
    assert.equal(withRegistry((reg) => reg.getCompletion(ctx.id, ctx.specHash)), null);
  } finally {
    ctx.restore();
  }
});

test("a non-zero exit ends failed", async () => {
  const ctx = setup();
  try {
    const r = await launch(ctx, "claude", [], { env: { FAKE_EXIT: "1" } });
    assert.equal(r.code, 1);
    assert.equal(stateOf(ctx), "failed");
    assert.ok(r.stdout.includes("Final state: failed"));
  } finally {
    ctx.restore();
  }
});

test("a BLOCKED line in PROGRESS.md ends blocked with the reason", async () => {
  const ctx = setup();
  try {
    const r = await launch(ctx, "claude", [], { env: { FAKE_PROGRESS: "blocked" } });
    assert.equal(r.code, 1);
    assert.equal(stateOf(ctx), "blocked");
    assert.equal(withRegistry((reg) => reg.getProject(ctx.id)?.blockReason), "needs a human decision");
  } finally {
    ctx.restore();
  }
});

test("resume reuses the previous session unless --fresh is given", async () => {
  const ctx = setup({ state: "interrupted" });
  try {
    withRegistry((reg) =>
      reg.insertRun({
        id: "r-prev",
        projectId: ctx.id,
        orchestrator: "claude",
        promptKind: "start",
        sessionId: "sess-prev",
        specHash: ctx.specHash,
        startedAt: new Date(Date.now() - 60_000).toISOString(),
      }),
    );
    const resumed = await launch(ctx, "claude", [], { env: { FAKE_ECHO_PROMPT: "1" } });
    assert.deepEqual(resumed.spawned[0].args.slice(-2), ["--resume", "sess-prev"]);
    assert.ok(!resumed.spawned[0].args.includes("--session-id"));
    assert.ok(readFileSync(join(runDirOf(ctx), "prompt.md"), "utf8").includes("Resuming after"));
    assert.ok(readFileSync(join(runDirOf(ctx), "events.jsonl"), "utf8").includes('"recovery":true'));

    const fresh = await launch(ctx, "claude", ["--fresh"]);
    assert.ok(fresh.spawned[0].args.includes("--session-id"));
    assert.ok(!fresh.spawned[0].args.includes("--resume"));
  } finally {
    ctx.restore();
  }
});


test("a missing persisted Codex session recovers from the plan with a fresh session", async () => {
  const ctx = setup({ state: "interrupted" });
  try {
    writePlan(ctx, true);
    withRegistry((reg) => reg.insertRun({
      id: "missing-rollout", projectId: ctx.id, orchestrator: "codex", promptKind: "start",
      sessionId: "test-thread", specHash: ctx.specHash,
    }));
    const result = await launch(ctx, "codex", [], { env: { FAKE_RESUME_MISSING: "1" } });
    assert.equal(result.code, 0);
    assert.equal(result.spawned.length, 2);
    assert.ok(result.spawned[0].args.includes("resume"));
    assert.ok(!result.spawned[1].args.includes("resume"));
    assert.match(result.stdout, /Recovering from the plan in a fresh session/);
    assert.equal(stateOf(ctx), "completed");
  } finally {
    ctx.restore();
  }
});

test("active workers from reconciliation refuse the launch", async () => {
  const ctx = setup({ state: "interrupted" });
  try {
    const r = await launch(ctx, "claude", [], {
      skipSpawn: true,
      deps: {
        reconcile: () =>
          emptyReport({ activeWorkers: [{ kind: "lane_lock", detail: "docs/review/runs/x.lock" }] }),
      },
    });
    assert.equal(r.code, 3);
    assert.equal(r.stderr, `Workers still running for ${ctx.repo}: 1. Wait or stop them first.\n`);
    assert.equal(r.spawned.length, 0);
  } finally {
    ctx.restore();
  }
});

test("a hot quota window refuses without --yes and proceeds with it", async () => {
  const ctx = setup();
  try {
    const deps: Partial<LaunchDeps> = {
      usage: () => ({ windows: [{ name: "5h", used_percent: 96 }] }),
    };
    const refused = await launch(ctx, "claude", [], { deps, skipSpawn: true });
    assert.equal(refused.code, 3);
    assert.equal(
      refused.stderr,
      "OpenCode Go quota window 5h is 96% used (>= 95%). Re-run with --yes to continue.\n",
    );
    assert.equal(refused.spawned.length, 0);

    const forced = await launch(ctx, "claude", ["--yes"], { deps });
    assert.equal(forced.spawned.length, 3);
  } finally {
    ctx.restore();
  }
});

test("an unreadable quota report only warns", async () => {
  const ctx = setup();
  try {
    const r = await launch(ctx, "claude", [], {
      deps: {
        usage: () => {
          throw new Error("hermes usage exploded");
        },
      },
    });
    assert.equal(r.spawned.length, 3);
    assert.ok(r.stderr.includes("Quota check failed"));
  } finally {
    ctx.restore();
  }
});

test("a missing binary refuses with its name", async () => {
  const ctx = setup();
  try {
    const r = await launch(ctx, "claude", [], {
      skipSpawn: true,
      deps: { which: (bin: string) => (bin === "hermes" ? null : "/usr/bin/fake") },
    });
    assert.equal(r.code, 3);
    assert.equal(r.stderr, "hermes not found on PATH.\n");
    assert.equal(r.spawned.length, 0);
  } finally {
    ctx.restore();
  }
});

test("legacy completion without a receipt is re-evaluated", async () => {
  const ctx = setup({ state: "completed" });
  try {
    const r = await launch(ctx, "claude", []);
    assert.equal(r.code, 1);
    assert.equal(r.spawned.length, 3);
    assert.equal(stateOf(ctx), "interrupted");
  } finally {
    ctx.restore();
  }
});


test("a worker lane blocker ends the run without a correction retry", async () => {
  const ctx = setup();
  try {
    const spec = readSpec(ctx.repo)!;
    const plan = fixturePlan(spec);
    const task = plan.phases[0].tasks[0].id.toUpperCase();
    const dir = planDirectory(ctx.id, spec.hash, ctx.home);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, PLAN_FILE), JSON.stringify(plan));
    const root = laneRoot(ctx.home, ctx.id);
    const lane = "sqlite-persistence";
    prepareWorkerProtocol(ctx.home, ctx.id, root);
    mkdirSync(join(root, "legacy-locks", lane), { recursive: true });
    const result = await launch(ctx, "claude", [], { beforeSpawn(env) {
      recordWorkerBlock(root, spec.hash, { task, lane, lockName: lane, run: env.FORCE_RUN_ID!,
        at: new Date().toISOString(), reason: "legacy directory present" });
    } });
    assert.equal(result.code, WORKER_LOCK_BLOCKED_EXIT, result.stdout + result.stderr);
    assert.equal(result.spawned.length, 1);
    assert.equal(stateOf(ctx), "blocked");
    assert.match(result.stdout, /Worker lock contention/);
  } finally { ctx.restore(); }
});

test("checked mode keeps Claude's permission checks, disables workers and withholds secrets", async () => {
  const ctx = setup();
  try {
    const r = await launch(ctx, "claude", [], { env: { FORCE_EXECUTION_MODE: "", AWS_SECRET_ACCESS_KEY: "invented-aws-value" },
      deps: { which: (name: string) => name === "hermes" ? null : "/usr/bin/fake" } });
    const { args, options } = r.spawned[0];
    assert.ok(!args.includes("bypassPermissions"));
    assert.equal(args[args.indexOf("--permission-mode") + 1], "acceptEdits");
    assert.equal(args[args.indexOf("--setting-sources") + 1], "user");
    assert.equal(options.env!.FORCE_WORKER_RUNNER, undefined);
    assert.equal(options.env!.AWS_SECRET_ACCESS_KEY, undefined);
    assert.match(r.stdout, /Execution: CHECKED/);
    const prompt = readFileSync(join(options.env!.FORCE_RUN_DIR!, "prompt.md"), "utf8");
    assert.match(prompt, /Implement each task yourself/);
  } finally {
    ctx.restore();
  }
});

test("checked mode is refused for Codex before anything spawns", async () => {
  const ctx = setup();
  try {
    const r = await launch(ctx, "codex", ["--checked"], { skipSpawn: true });
    assert.equal(r.code, 3);
    assert.match(r.stderr, /not supported for Codex/);
    assert.equal(r.spawned.length, 0);
  } finally {
    ctx.restore();
  }
});

test("an unusable configured workflow stops the launch", async () => {
  const ctx = setup();
  try {
    const r = await launch(ctx, "claude", [], { skipSpawn: true, env: { FORCE_WORKFLOW: join(ctx.home, "absent.md") } });
    assert.equal(r.code, 3);
    assert.match(r.stderr, /file not found/);
    assert.equal(r.spawned.length, 0);
  } finally {
    ctx.restore();
  }
});

test("the run keeps a copy of the chosen workflow and records its hash", async () => {
  const ctx = setup();
  try {
    const file = join(ctx.home, "mine.md");
    writeFileSync(file, "my rules\n");
    const r = await launch(ctx, "claude", [], { env: { FORCE_WORKFLOW: file } });
    const runDir = r.spawned[0].options.env!.FORCE_RUN_DIR!;
    assert.equal(readFileSync(join(runDir, "workflow.md"), "utf8"), "my rules\n");
    assert.ok(readFileSync(join(runDir, "prompt.md"), "utf8").includes(join(runDir, "workflow.md")));
    const runtime = JSON.parse(readFileSync(join(runDir, "runtime.json"), "utf8"));
    assert.equal(runtime.workflow.source, "FORCE_WORKFLOW");
    assert.equal(runtime.mode, "unattended");
  } finally {
    ctx.restore();
  }
});

test("an unknown run option is refused instead of ignored", async () => {
  const ctx = setup();
  try {
    const r = await launch(ctx, "claude", ["--yolo"], { skipSpawn: true });
    assert.equal(r.code, 2);
    assert.match(r.stderr, /Unknown option: --yolo.*force modes/);
    assert.equal(r.spawned.length, 0);
  } finally {
    ctx.restore();
  }
});
