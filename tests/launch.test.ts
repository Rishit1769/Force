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
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { cmdLaunch, type LaunchDeps, type LaunchIo } from "../src/cli/launch.ts";
import { lockHolder } from "../src/core/lock.ts";
import { projectId } from "../src/core/paths.ts";
import type { RecoveryReport } from "../src/core/reconcile.ts";
import { openRegistry, type ProjectState, type Registry } from "../src/core/registry.ts";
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
    gate: () => ({ ok: true, results: [{ check: "fake.gate", ok: true, detail: "ok" }] }),
    startGateway: () => ({ child: {} as unknown as ChildProcess, stop: onStop }),
    ensureNetworks: () => {},
    ensureProxy: () => {},
    canary: () => ({ ok: true, detail: "ok" }),
    ensureProjectHome: () => ({ home: ctx.projectHome, configHash: "config-hash" }),
    ensureDocker: async () => ({ ok: true, started: false, waitedMs: 0, detail: "already running" }),
    runDocker: () => ({ status: 0 }),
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
    return realSpawn(process.execPath, ["--no-warnings", script], {
      cwd: spawnOptions.cwd,
      env: { ...(spawnOptions.env as NodeJS.ProcessEnv), ...options.env },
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
    env: { ...process.env, ...options.env },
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
  assert.equal(dirs.length, 1);
  return join(ctx.home, "runs", dirs[0]);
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

test("a failed isolation gate blocks, releases the lock and never spawns", async () => {
  const ctx = setup();
  try {
    const r = await launch(ctx, "claude", [], {
      skipSpawn: true,
      deps: {
        gate: () => ({
          ok: false,
          results: [
            { check: "proxy.hardened", ok: false, detail: "capDropAll=false" },
            { check: "docker.daemon", ok: true, detail: "reachable" },
          ],
        }),
      },
    });
    assert.equal(r.code, 3);
    assert.equal(r.stderr, "Isolation check failed: proxy.hardened\n");
    assert.equal(r.spawned.length, 0);
    assert.equal(stateOf(ctx), "blocked");
    assert.equal(withRegistry((reg) => lockHolder(reg, ctx.id)), undefined);
    assert.ok(
      withRegistry((reg) =>
        reg.listSecurityEvents({ projectId: ctx.id }).some((e) => e.kind === "isolation_gate_failed"),
      ),
    );
  } finally {
    ctx.restore();
  }
});

test("docker unavailable blocks, records the reason and never spawns", async () => {
  const ctx = setup();
  try {
    const r = await launch(ctx, "claude", [], {
      skipSpawn: true,
      deps: {
        ensureDocker: async () => ({
          ok: false,
          started: true,
          waitedMs: 180_000,
          detail: "Docker did not become ready within 180s",
        }),
      },
    });
    assert.equal(r.code, 3);
    assert.equal(r.stderr, "Docker unavailable: Docker did not become ready within 180s\n");
    assert.equal(r.spawned.length, 0);
    assert.equal(stateOf(ctx), "blocked");
    assert.equal(withRegistry((reg) => lockHolder(reg, ctx.id)), undefined);
    assert.ok(
      withRegistry((reg) =>
        reg.listSecurityEvents({ projectId: ctx.id }).some((e) => e.kind === "docker_unavailable"),
      ),
    );
    assert.equal(withRegistry((reg) => reg.getProject(ctx.id)?.blockReason), "docker unavailable: Docker did not become ready within 180s");
  } finally {
    ctx.restore();
  }
});

test("claude argv is exact and the child env is pinned", async () => {
  const ctx = setup();
  try {
    const r = await launch(ctx, "claude", []);
    assert.equal(r.spawned.length, 1);
    const { command, args, options } = r.spawned[0];
    assert.equal(command, "claude");
    const runDir = runDirOf(ctx);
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
      "acceptEdits",
      "--settings",
      join(runDir, "claude-settings.json"),
      "--append-system-prompt-file",
      join(runDir, "prompt.md"),
      "--session-id",
      args[args.length - 1],
    ]);
    for (const arg of args) {
      const forbidden =
        arg === "-s" ||
        arg === "--sandbox" ||
        ["bypassPermissions", "dangerously", "danger-full-access", "--yolo"].some((token) =>
          arg.includes(token),
        );
      assert.equal(forbidden, false, `argv must not contain a bypass: ${arg}`);
    }
    const env = options.env as NodeJS.ProcessEnv;
    assert.equal(env.HERMES_HOME, ctx.projectHome);
    assert.equal(env.DS_TOOLSETS, "terminal,file,todo");
    assert.equal(env.FORCE_PROJECT_ID, ctx.id);
    assert.equal(env.FORCE_RUN_DIR, runDir);
    assert.equal(env.FORCE_REPO, ctx.repo);
    assert.equal(env.FORCE_HOME_DIR, ctx.home);
    assert.equal(env.FORCE_MAX_WORKERS, "3");
    assert.equal(env.PATH?.startsWith(`${join(ctx.home, "bin")}:`), true);
    assert.equal(options.cwd, ctx.repo);
    assert.equal(existsSync(join(runDir, "claude-settings.json")), true);
    assert.equal(existsSync(join(runDir, "prompt.md")), true);
    assert.equal(existsSync(join(ctx.home, "bin", "ds")), true);
  } finally {
    ctx.restore();
  }
});

test("codex argv uses exec and never a sandbox flag", async () => {
  const ctx = setup();
  try {
    const r = await launch(ctx, "codex", []);
    assert.equal(r.spawned.length, 1);
    const { command, args } = r.spawned[0];
    assert.equal(command, "codex");
    assert.equal(args[0], "exec");
    assert.equal(args[1], "-p");
    assert.equal(args[2], "dslab");
    assert.equal(args[3], "-C");
    assert.equal(args[4], ctx.repo);
    assert.ok(args.includes("--skip-git-repo-check"));
    assert.ok(args.includes("--json"));
    assert.ok(args.includes("-o"));
    assert.ok(args.includes(`default_permissions="force"`));
    assert.equal(args[args.length - 1], "-");
    assert.ok(!args.includes("-s"));
    assert.ok(!args.includes("--sandbox"));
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
    assert.equal(r.spawned.length, 1);
    const runDir = runDirOf(ctx);
    const events = readFileSync(join(runDir, "events.jsonl"), "utf8");
    assert.ok(events.length > 0);
    assert.ok(!events.includes(secret));
    assert.ok(events.includes("[REDACTED]"));
    const stderrLog = readFileSync(join(runDir, "stderr.log"), "utf8");
    assert.ok(!stderrLog.includes(secret));
    assert.equal(withRegistry((reg) => reg.latestRun(ctx.id)?.sessionId), "sess-fake-redact");
    assert.ok(r.stdout.includes("[claude] init session=sess-fake-redact"));
    assert.ok(r.stdout.includes("[claude] tool_use Bash"));
  } finally {
    ctx.restore();
  }
});

test("COMPLETE plus a passing container verification ends completed", async () => {
  const ctx = setup();
  try {
    let dockerArgs: string[] = [];
    const r = await launch(ctx, "claude", [], {
      env: { FAKE_PROGRESS: "complete" },
      deps: {
        runDocker: (args: string[]) => {
          dockerArgs = args;
          return { status: 0 };
        },
      },
    });
    assert.equal(r.code, 0);
    assert.equal(stateOf(ctx), "completed");
    assert.deepEqual(dockerArgs.slice(0, 6), [
      "run",
      "--rm",
      "--user",
      `${process.getuid?.()}:${process.getgid?.()}`,
      "--cap-drop",
      "ALL",
    ]);
    assert.ok(dockerArgs.includes("--security-opt"));
    assert.ok(dockerArgs.includes("no-new-privileges"));
    assert.ok(dockerArgs.includes("--network"));
    assert.ok(dockerArgs.includes(`force-int-${ctx.id}`));
    assert.ok(dockerArgs.includes(`${ctx.repo}:/workspace`));
    assert.ok(dockerArgs.includes("force-worker:1"));
    assert.equal(dockerArgs[dockerArgs.length - 1], "pnpm test");
    const verification = withRegistry(
      (reg) =>
        reg.prepare("SELECT command, passed FROM verifications WHERE project_id = ?").get(ctx.id) as
          | { command: string; passed: number }
          | undefined,
    );
    assert.equal(verification?.command, "pnpm test");
    assert.equal(verification?.passed, 1);
    assert.equal(r.stderr, "");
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
        startedAt: new Date(Date.now() - 60_000).toISOString(),
      }),
    );
    const resumed = await launch(ctx, "claude", []);
    assert.deepEqual(resumed.spawned[0].args.slice(-2), ["--resume", "sess-prev"]);
    assert.ok(!resumed.spawned[0].args.includes("--session-id"));
    assert.ok(readFileSync(join(runDirOf(ctx), "prompt.md"), "utf8").includes("Resuming after"));

    const fresh = await launch(ctx, "claude", ["--fresh"]);
    assert.ok(fresh.spawned[0].args.includes("--session-id"));
    assert.ok(!fresh.spawned[0].args.includes("--resume"));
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
    assert.equal(forced.spawned.length, 1);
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
    assert.equal(r.spawned.length, 1);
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
      deps: { which: (bin: string) => (bin === "ds" ? null : "/usr/bin/fake") },
    });
    assert.equal(r.code, 3);
    assert.equal(r.stderr, "ds not found on PATH.\n");
    assert.equal(r.spawned.length, 0);
  } finally {
    ctx.restore();
  }
});

test("a guardian gate failure kills the orchestrator and blocks the project", async () => {
  const ctx = setup();
  try {
    let calls = 0;
    const started = Date.now();
    const r = await launch(ctx, "claude", [], {
      env: { FAKE_SLEEP: "5000" },
      deps: {
        guardianIntervalMs: 25,
        killGraceMs: 20,
        gate: () => {
          calls += 1;
          return calls === 1
            ? { ok: true, results: [{ check: "first", ok: true, detail: "ok" }] }
            : { ok: false, results: [{ check: "proxy.hardened", ok: false, detail: "gone" }] };
        },
      },
    });
    assert.ok(Date.now() - started < 4000, "the orchestrator should be killed promptly");
    assert.equal(r.code, 1);
    assert.equal(stateOf(ctx), "blocked");
    assert.ok(calls >= 2);
    assert.ok(r.stops >= 1);
    assert.ok(
      withRegistry((reg) =>
        reg.listSecurityEvents({ projectId: ctx.id }).some((e) => e.kind === "isolation_lost"),
      ),
    );
    assert.equal(withRegistry((reg) => lockHolder(reg, ctx.id)), undefined);
  } finally {
    ctx.restore();
  }
});

test("a completed project short-circuits with exit 0", async () => {
  const ctx = setup({ state: "completed" });
  try {
    const r = await launch(ctx, "claude", [], { skipSpawn: true });
    assert.equal(r.code, 0);
    assert.equal(r.stdout, "Project is completed. Nothing to do.\n");
    assert.equal(r.spawned.length, 0);
  } finally {
    ctx.restore();
  }
});
