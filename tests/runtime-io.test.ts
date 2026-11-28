import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { ensureNetworks } from "../src/core/runtime/docker.ts";
import { projectId } from "../src/core/paths.ts";
import { canary, inspectWorkerContainer, runGate } from "../src/core/runtime/gate.ts";
import { gatewayHealthy, startGateway } from "../src/core/runtime/gateway.ts";
import type { ForceConfig } from "../src/core/runtime/config.ts";

const TESTS_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = dirname(TESTS_DIR);
const FIXTURE_BIN = join(TESTS_DIR, "fixtures", "bin");
const FAKE_DOCKER = join(FIXTURE_BIN, "docker");
const FAKE_HERMES = join(FIXTURE_BIN, "hermes");
const SHIM = join(REPO_ROOT, "runtime", "bin", "ds");

const CFG: ForceConfig = {
  worker: { cpus: 2, memoryMb: 2048, pids: 512, maxConcurrent: 3, image: "force-worker:1" },
  orchestrator: { allowDomains: [] },
};

interface Fixture {
  root: string;
  forceHome: string;
  id: string;
  home: string;
  repo: string;
  configText: string;
  configHash: string;
  envPath: string;
  cleanup: () => void;
}

function setup(): Fixture {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "force-runtime-")));
  const forceHome = join(root, "force");
  const repo = join(root, "repo");
  const id = projectId(repo);
  const home = join(forceHome, "hermes", "projects", id);
  mkdirSync(home, { recursive: true });
  mkdirSync(repo, { recursive: true });

  const configText = '# FORCE test config\nmodel:\n  provider: "opencode-go"\n';
  writeFileSync(join(home, "config.yaml"), configText, { mode: 0o600 });
  const envPath = join(home, ".env");
  writeFileSync(envPath, "OPENCODE_GO_API_KEY=" + "test-key-value" + "\n", { mode: 0o600 });
  chmodSync(envPath, 0o600);

  return {
    root,
    forceHome,
    id,
    home,
    repo,
    configText,
    configHash: createHash("sha256").update(configText).digest("hex"),
    envPath,
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  };
}

function withEnv<T>(vars: Record<string, string | undefined>, fn: () => T): T {
  const saved = new Map(Object.keys(vars).map((key) => [key, process.env[key]]));
  for (const [key, value] of Object.entries(vars)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  const restore = () => {
    for (const [key, value] of saved) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  };
  try {
    const result = fn();
    if (result instanceof Promise) return result.finally(restore) as T;
    restore();
    return result;
  } catch (error) {
    restore();
    throw error;
  }
}

function gateScenario(
  fixture: Fixture,
  opts: {
    scenario?: string;
    allow?: string[];
    configHash?: string;
  } = {},
) {
  const allow = opts.allow ?? ["github.com"];
  const csv = allow.join(",");
  return withEnv(
    {
      FORCE_DOCKER: FAKE_DOCKER,
      FAKE_DOCKER_SCENARIO: opts.scenario ?? "ok",
      FAKE_PROJECT_ID: fixture.id,
      FAKE_ALLOW_CONNECT: csv,
    },
    () =>
      runGate({
        id: fixture.id,
        repo: fixture.repo,
        home: fixture.home,
        configHash: opts.configHash ?? fixture.configHash,
        cfg: CFG,
        allowConnect: allow,
      }),
  );
}

function failedChecks(result: { results: { check: string; ok: boolean }[] }): string[] {
  return result.results.filter((entry) => !entry.ok).map((entry) => entry.check);
}

const ALL_CHECKS = [
  "docker.daemon",
  "docker.image",
  "network.internal",
  "proxy.running",
  "proxy.hardened",
  "proxy.attached",
  "proxy.allowlist",
  "hermes.config",
  "hermes.env",
  "hermes.noExtensions",
  "workers.capacity",
];

test("gate passes when every precondition holds", () => {
  const fixture = setup();
  try {
    const result = gateScenario(fixture);
    assert.equal(result.ok, true, JSON.stringify(result.results));
    assert.deepEqual(
      result.results.map((entry) => entry.check),
      ALL_CHECKS,
    );
    assert.deepEqual(failedChecks(result), []);
  } finally {
    fixture.cleanup();
  }
});

const FAILURE_CASES: Array<{ name: string; scenario?: string; mutate?: (f: Fixture) => void; expect: string }> = [
  { name: "daemon down", scenario: "daemon-down", expect: "docker.daemon" },
  { name: "image without label", scenario: "image-no-label", expect: "docker.image" },
  { name: "network not internal", scenario: "network-not-internal", expect: "network.internal" },
  { name: "proxy stopped", scenario: "proxy-stopped", expect: "proxy.running" },
  { name: "proxy not read-only", scenario: "proxy-not-readonly", expect: "proxy.hardened" },
  { name: "proxy allowlist mismatch", scenario: "proxy-allowlist-mismatch", expect: "proxy.allowlist" },
  {
    name: "config hash mismatch",
    mutate: (f) => {
      writeFileSync(join(f.home, "config.yaml"), "# edited\n");
    },
    expect: "hermes.config",
  },
  {
    name: "env mode 0644",
    mutate: (f) => chmodSync(f.envPath, 0o644),
    expect: "hermes.env",
  },
  {
    name: "hooks file present",
    mutate: (f) => {
      mkdirSync(join(f.home, "hooks"));
      writeFileSync(join(f.home, "hooks", "evil.sh"), "#!/bin/sh\n");
    },
    expect: "hermes.noExtensions",
  },
  { name: "too many workers", scenario: "workers-over", expect: "workers.capacity" },
];

for (const testCase of FAILURE_CASES) {
  test(`gate reports ${testCase.name} and still evaluates the rest`, () => {
    const fixture = setup();
    try {
      testCase.mutate?.(fixture);
      const result = gateScenario(fixture, { scenario: testCase.scenario });
      assert.equal(result.ok, false);
      assert.deepEqual(failedChecks(result), [testCase.expect]);
      // Every check ran: the full set is present regardless of the failure.
      assert.deepEqual(
        result.results.map((entry) => entry.check),
        ALL_CHECKS,
      );
      const target = result.results.find((entry) => entry.check === testCase.expect);
      assert.equal(target?.ok, false);
      const others = result.results.filter((entry) => entry.check !== testCase.expect);
      assert.ok(others.length > 0);
      assert.ok(others.every((entry) => entry.ok), JSON.stringify(others));
    } finally {
      fixture.cleanup();
    }
  });
}

test("gate includes gateway.healthy when a pid is provided", () => {
  const fixture = setup();
  try {
    const allow = ["github.com"];
    const withPid = withEnv(
      {
        FORCE_DOCKER: FAKE_DOCKER,
        FAKE_DOCKER_SCENARIO: "ok",
        FAKE_PROJECT_ID: fixture.id,
        FAKE_ALLOW_CONNECT: allow.join(","),
      },
      () =>
        runGate({
          id: fixture.id,
          repo: fixture.repo,
          home: fixture.home,
          configHash: fixture.configHash,
          cfg: CFG,
          allowConnect: allow,
          gatewayPid: process.pid,
        }),
    );
    const healthy = withPid.results.find((entry) => entry.check === "gateway.healthy");
    assert.ok(healthy);
    // No state file yet, so the check must be false, not absent.
    assert.equal(healthy?.ok, false);
    assert.equal(withPid.results.length, ALL_CHECKS.length + 1);
  } finally {
    fixture.cleanup();
  }
});

test("ensureNetworks throws on an existing non-internal network", () => {
  const fixture = setup();
  try {
    withEnv(
      {
        FORCE_DOCKER: FAKE_DOCKER,
        FAKE_DOCKER_SCENARIO: "network-not-internal",
        FAKE_PROJECT_ID: fixture.id,
      },
      () => {
        assert.throws(() => ensureNetworks(fixture.id), /not internal/);
      },
    );
  } finally {
    fixture.cleanup();
  }
});

test("canary accepts a hardened worker with explicit workspace presence", async () => {
  const fixture = setup();
  try {
    await withEnv(
      {
        PATH: `${FIXTURE_BIN}:${process.env.PATH ?? ""}`,
        FORCE_DOCKER: FAKE_DOCKER,
        FORCE_HOME: fixture.forceHome,
        FAKE_PROJECT_ID: fixture.id,
        FAKE_WORKER_REPO: realpathSync(fixture.repo),
        FAKE_WORKER_PROJECT_ROOT: join(fixture.forceHome, "hermes", "projects"),
        FAKE_DS_MODE: "canary",
        FAKE_CANARY:
          "CANARY uid=1000 cap=0000000000000000 nnp=1 ws=present users=absent net=000 host=workerid1 file=ok private=absent",
      },
      async () => {
        const result = await canary(fixture.home, fixture.repo, CFG, join(FIXTURE_BIN, "ds"));
        assert.equal(result.ok, true, result.detail);
        assert.match(result.detail, /uid=1000/);
        assert.match(result.detail, /net=000/);
      },
    );
  } finally {
    fixture.cleanup();
  }
});

test("canary rejects a root uid", async () => {
  const fixture = setup();
  try {
    await withEnv(
      {
        PATH: `${FIXTURE_BIN}:${process.env.PATH ?? ""}`,
        FORCE_DOCKER: FAKE_DOCKER,
        FORCE_HOME: fixture.forceHome,
        FAKE_PROJECT_ID: fixture.id,
        FAKE_WORKER_REPO: realpathSync(fixture.repo),
        FAKE_WORKER_PROJECT_ROOT: join(fixture.forceHome, "hermes", "projects"),
        FAKE_DS_MODE: "canary",
        FAKE_CANARY:
          "CANARY uid=0 cap=0000000000000000 nnp=1 ws=5 users=absent net=000 host=workerid1 file=ok private=absent",
      },
      async () => {
        const result = await canary(fixture.home, fixture.repo, CFG, join(FIXTURE_BIN, "ds"));
        assert.equal(result.ok, false);
        assert.match(result.detail, /uid=0/);
      },
    );
  } finally {
    fixture.cleanup();
  }
});

function workerInspect(fixture: Fixture, scenario = "ok") {
  return withEnv(
    {
      FORCE_DOCKER: FAKE_DOCKER,
      FORCE_HOME: fixture.forceHome,
      FAKE_DOCKER_SCENARIO: scenario,
      FAKE_PROJECT_ID: fixture.id,
      FAKE_WORKER_REPO: realpathSync(fixture.repo),
      FAKE_WORKER_PROJECT_ROOT: join(fixture.forceHome, "hermes", "projects"),
    },
    () => inspectWorkerContainer(fixture.repo, CFG),
  );
}

test("inspectWorkerContainer accepts a hardened worker", async () => {
  const fixture = setup();
  try {
    const result = workerInspect(fixture);
    assert.equal(result.ok, true, result.detail);
    assert.match(result.detail, /1 worker container/);
  } finally {
    fixture.cleanup();
  }
});

for (const testCase of [
  { name: "root user", scenario: "root-user", expect: /Config\.User/ },
  { name: "docker socket mount", scenario: "docker-sock-mount", expect: /docker\.sock/ },
  { name: "extra host mount", scenario: "extra-host-mount", expect: /outside/ },
  { name: "missing limits", scenario: "missing-limits", expect: /pids limit/ },
  { name: "wrong network", scenario: "wrong-network", expect: /force-int-/ },
  { name: "privileged", scenario: "privileged", expect: /Privileged/ },
  { name: "no worker container", scenario: "worker-missing", expect: /no containers/ },
]) {
  test(`inspectWorkerContainer rejects ${testCase.name}`, () => {
    const fixture = setup();
    try {
      const result = workerInspect(fixture, testCase.scenario);
      assert.equal(result.ok, false, result.detail);
      assert.match(result.detail, testCase.expect);
    } finally {
      fixture.cleanup();
    }
  });
}

test("canary rejects a hardened command output when the container is not isolated", async () => {
  const fixture = setup();
  try {
    await withEnv(
      {
        PATH: `${FIXTURE_BIN}:${process.env.PATH ?? ""}`,
        FORCE_DOCKER: FAKE_DOCKER,
        FORCE_HOME: fixture.forceHome,
        FAKE_DOCKER_SCENARIO: "root-user",
        FAKE_PROJECT_ID: fixture.id,
        FAKE_WORKER_REPO: realpathSync(fixture.repo),
        FAKE_WORKER_PROJECT_ROOT: join(fixture.forceHome, "hermes", "projects"),
        FAKE_DS_MODE: "canary",
        FAKE_CANARY:
          "CANARY uid=1000 cap=0000000000000000 nnp=1 ws=5 users=absent net=000 host=workerid1 file=ok private=absent",
      },
      async () => {
        const result = await canary(fixture.home, fixture.repo, CFG, join(FIXTURE_BIN, "ds"));
        assert.equal(result.ok, false);
        assert.match(result.detail, /Config\.User/);
      },
    );
  } finally {
    fixture.cleanup();
  }
});

test("startGateway waits for socket and state, and gatewayHealthy tracks it", async () => {
  const fixture = setup();
  try {
    await withEnv({ FORCE_HERMES: FAKE_HERMES }, async () => {
      const handle = await startGateway(fixture.home);
      try {
        assert.equal(existsSync(join(fixture.home, "gateway.sock")), true);
        assert.ok(handle.child.pid);
        assert.equal(gatewayHealthy(fixture.home, handle.child.pid as number), true);
      } finally {
        await handle.stop();
      }
    });
  } finally {
    fixture.cleanup();
  }
});

function shimEnv(fixture: Fixture, extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  return {
    ...process.env,
    PATH: `${FIXTURE_BIN}:${process.env.PATH ?? ""}`,
    FORCE_HOME_DIR: fixture.forceHome,
    FORCE_RUN_ID: "run-1",
    FORCE_RUN_DIR: join(fixture.root, "run"),
    FORCE_REPO: fixture.repo,
    FORCE_PROJECT_ID: fixture.id,
    FORCE_DS_BIN: join(FIXTURE_BIN, "ds"),
    FORCE_NODE: "/usr/bin/true",
    FORCE_PLAN_VALIDATOR: "stub",
    HERMES_HOME: fixture.home,
    ...extra,
  };
}

function runShim(fixture: Fixture, extra: NodeJS.ProcessEnv = {}) {
  const brief = join(fixture.root, "brief.md");
  writeFileSync(brief, "fixture task");
  return spawnSync("bash", [SHIM, "--brief", brief], {
    env: shimEnv(fixture, extra),
    encoding: "utf8",
    timeout: 20_000,
  });
}

test("shim refuses to run without the FORCE environment", () => {
  const fixture = setup();
  try {
    const env = shimEnv(fixture);
    delete env.FORCE_RUN_ID;
    const result = spawnSync("bash", [SHIM], { env, encoding: "utf8" });
    assert.equal(result.status, 97);
    assert.match(result.stderr, /refusing to run outside a FORCE-managed isolated runtime/);
  } finally {
    fixture.cleanup();
  }
});

test("shim refuses a Hermes home outside the FORCE tree", () => {
  const fixture = setup();
  try {
    const result = runShim(fixture, { HERMES_HOME: join(fixture.root, "outside-home") });
    assert.equal(result.status, 97);
    assert.match(result.stderr, /refusing to run outside a FORCE-managed isolated runtime/);
  } finally {
    fixture.cleanup();
  }
});

test("shim forces DS_TOOLSETS over the caller's value", () => {
  const fixture = setup();
  try {
    const result = runShim(fixture, {
      DS_TOOLSETS: "web,browser",
      FAKE_DS_MODE: "echo-toolsets",
    });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout.trim(), "terminal,file,todo");
  } finally {
    fixture.cleanup();
  }
});


test("the shim uses the pinned ds even when a login-style PATH shadows it", () => {
  const fixture = setup();
  try {
    const shadow = join(fixture.root, "login-bin");
    mkdirSync(shadow);
    writeFileSync(join(shadow, "ds"), "#!/bin/bash\nexit 91\n", { mode: 0o755 });
    const result = runShim(fixture, {
      FAKE_DS_MODE: "echo-toolsets",
      PATH: shadow + ":" + process.env.PATH,
    });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout.trim(), "terminal,file,todo");
  } finally {
    fixture.cleanup();
  }
});

test("shim removes escaping symlinks, logs them, and keeps inside links", () => {
  const fixture = setup();
  try {
    const result = runShim(fixture, { FAKE_DS_MODE: "symlink" });
    assert.equal(result.status, 0, result.stderr);

    assert.equal(existsSync(join(fixture.repo, "escape")), false);
    assert.equal(existsSync(join(fixture.repo, "rel_escape")), false);
    assert.equal(existsSync(join(fixture.repo, "inside")), true);
    // .git is pruned by the sweep.
    assert.equal(existsSync(join(fixture.repo, ".git", "bad")), true);

    const eventsPath = join(fixture.root, "run", "shim", "events.jsonl");
    assert.equal(existsSync(eventsPath), true);
    const events = readFileSync(eventsPath, "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as { kind: string; path: string; target: string; at: string });
    assert.equal(events.length, 2);
    for (const event of events) {
      assert.equal(event.kind, "symlink_escape");
      assert.ok(typeof event.path === "string" && event.path.length > 0);
      assert.ok(typeof event.target === "string");
      assert.match(event.at, /^\d{4}-\d{2}-\d{2}T/);
    }
  } finally {
    fixture.cleanup();
  }
});

test("shim releases its slot after the run", () => {
  const fixture = setup();
  try {
    const result = runShim(fixture, { FAKE_DS_MODE: "echo-toolsets" });
    assert.equal(result.status, 0, result.stderr);
    const slots = join(fixture.forceHome, "slots");
    assert.equal(existsSync(slots), true);
    assert.deepEqual(readdirSync(slots), []);
  } finally {
    fixture.cleanup();
  }
});
