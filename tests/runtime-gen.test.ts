import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  ConfigError,
  loadForceConfig,
  type ForceConfig,
} from "../src/core/runtime/config.ts";
import {
  ensureProjectHome,
  projectHermesHome,
  renderHermesConfig,
} from "../src/core/runtime/hermesHome.ts";
import {
  assertNoBypass,
  claudeSettings,
  codexArgs,
  denyReadSet,
  findLeasePaths,
  tomlString,
  writableSet,
  type PolicyCtx,
} from "../src/core/runtime/policy.ts";

const API_KEY_NAME = "OPENCODE_GO_API_KEY";
const API_KEY_LINE = API_KEY_NAME + "=" + "sk-test-secret";
const API_KEY_VALUE = "sk-test-secret";

function defaultCfg(): ForceConfig {
  return {
    worker: { cpus: 2, memoryMb: 2048, pids: 512, maxConcurrent: 3, image: "force-worker:1" },
    orchestrator: { allowDomains: [] },
  };
}

function tempDir(): string {
  return mkdtempSync(join(tmpdir(), "force-runtime-"));
}

function withForceHome(dir: string, fn: () => void): void {
  const previous = process.env.FORCE_HOME;
  process.env.FORCE_HOME = dir;
  try {
    fn();
  } finally {
    if (previous === undefined) delete process.env.FORCE_HOME;
    else process.env.FORCE_HOME = previous;
  }
}

const GOLDEN = `# FORCE-managed Hermes home for project "abc123abc123" (generated; any edit fails the isolation gate).
model:
  provider: "opencode-go"
  default: "deepseek-v4.1-flash"
agent:
  disabled_toolsets: ["web", "browser", "code_execution", "vision", "image_gen", "tts", "delegation", "messaging", "cronjob", "homeassistant", "rl", "moa", "skills", "memory", "session_search"]
terminal:
  backend: "docker"
  cwd: "/workspace"
  timeout: 300
  home_mode: "profile"
  docker_image: "force-worker:1"
  docker_mount_cwd_to_workspace: false
  docker_volumes: ["/repos/demo:/workspace","/repos/demo/dream_build.md:/workspace/dream_build.md:ro","/repos/demo/.git:/workspace/.git:ro"]
  docker_run_as_host_user: true
  docker_network: true
  docker_extra_args: ["--network", "force-int-abc123abc123", "--pids-limit", "512", "--security-opt", "no-new-privileges"]
  docker_forward_env: []
  container_cpu: 2
  container_memory: 2048
  container_persistent: false
  lifetime_seconds: 300
security:
  allow_lazy_installs: false
`;

test("renderHermesConfig matches the golden output byte for byte", () => {
  const text = renderHermesConfig({ repo: "/repos/demo", id: "abc123abc123", cfg: defaultCfg() });
  assert.equal(text, GOLDEN);
});

test("renderHermesConfig renders configured values", () => {
  const cfg = defaultCfg();
  cfg.worker.cpus = 4;
  cfg.worker.memoryMb = 4096;
  cfg.worker.pids = 1024;
  cfg.worker.image = "registry.local/force-worker:2";
  const text = renderHermesConfig({ repo: "/repos/demo", id: "id1", cfg });
  assert.ok(text.includes('  docker_image: "registry.local/force-worker:2"\n'));
  assert.ok(text.includes('"--pids-limit", "1024"'));
  assert.ok(text.includes("  container_cpu: 4\n"));
  assert.ok(text.includes("  container_memory: 4096\n"));
});

test("renderHermesConfig rejects a repo containing colon, quote, newline or backslash", () => {
  for (const repo of ["/repos/demo:tag", '/repos/"demo"', "/repos/demo\nx", "/repos/demo\\x"]) {
    assert.throws(
      () => renderHermesConfig({ repo, id: "abc", cfg: defaultCfg() }),
      `repo should be rejected: ${JSON.stringify(repo)}`,
    );
  }
});

test("loadForceConfig returns the defaults when config.json is absent", () => {
  const root = tempDir();
  try {
    assert.deepEqual(loadForceConfig(root), defaultCfg());
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("loadForceConfig merges partial overrides over the defaults", () => {
  const root = tempDir();
  try {
    writeFileSync(
      join(root, "config.json"),
      JSON.stringify({
        worker: { cpus: 4, memoryMb: 4096 },
        orchestrator: { allowDomains: ["registry.npmjs.org"] },
      }),
    );
    const cfg = loadForceConfig(root);
    assert.equal(cfg.worker.cpus, 4);
    assert.equal(cfg.worker.memoryMb, 4096);
    assert.equal(cfg.worker.pids, 512);
    assert.equal(cfg.worker.maxConcurrent, 3);
    assert.equal(cfg.worker.image, "force-worker:1");
    assert.deepEqual(cfg.orchestrator.allowDomains, ["registry.npmjs.org"]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("loadForceConfig rejects invalid values naming the key", () => {
  const root = tempDir();
  const file = join(root, "config.json");
  const cases: Array<{ name: string; body: unknown; key: string }> = [
    { name: "cpus below range", body: { worker: { cpus: 0 } }, key: "worker.cpus" },
    { name: "cpus not integer", body: { worker: { cpus: 2.5 } }, key: "worker.cpus" },
    { name: "memory too small", body: { worker: { memoryMb: 256 } }, key: "worker.memoryMb" },
    { name: "pids too large", body: { worker: { pids: 8192 } }, key: "worker.pids" },
    { name: "maxConcurrent too large", body: { worker: { maxConcurrent: 9 } }, key: "worker.maxConcurrent" },
    { name: "bad image", body: { worker: { image: "Force Worker:1" } }, key: "worker.image" },
    { name: "untagged image", body: { worker: { image: "force-worker" } }, key: "worker.image" },
    { name: "bad domain", body: { orchestrator: { allowDomains: ["Registry.npmjs.org"] } }, key: "orchestrator.allowDomains" },
    { name: "worker not object", body: { worker: 5 }, key: "worker" },
    { name: "domains not array", body: { orchestrator: { allowDomains: "x" } }, key: "orchestrator.allowDomains" },
  ];
  try {
    for (const testCase of cases) {
      writeFileSync(file, JSON.stringify(testCase.body));
      assert.throws(
        () => loadForceConfig(root),
        (error: unknown) => error instanceof ConfigError && error.message.includes(testCase.key),
        testCase.name,
      );
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("loadForceConfig rejects malformed JSON", () => {
  const root = tempDir();
  try {
    writeFileSync(join(root, "config.json"), "{not json");
    assert.throws(() => loadForceConfig(root), ConfigError);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("ensureProjectHome writes a 0700 home and 0600 files with only the key line", () => {
  const root = tempDir();
  try {
    withForceHome(root, () => {
      const mainEnv = join(root, "main.env");
      writeFileSync(mainEnv, "OTHER=1\n" + API_KEY_LINE + "\n");
      const result = ensureProjectHome({
        repo: "/repos/demo",
        id: "proj1",
        cfg: defaultCfg(),
        mainEnvFile: mainEnv,
      });
      const home = projectHermesHome("proj1");
      assert.equal(result.home, home);
      assert.equal(statSync(home).mode & 0o777, 0o700);

      const configPath = join(home, "config.yaml");
      const configText = readFileSync(configPath, "utf8");
      assert.equal(statSync(configPath).mode & 0o777, 0o600);
      assert.equal(configText, renderHermesConfig({ repo: "/repos/demo", id: "proj1", cfg: defaultCfg() }));
      assert.equal(result.configHash, createHash("sha256").update(configText).digest("hex"));

      const envPath = join(home, ".env");
      const envText = readFileSync(envPath, "utf8");
      assert.equal(statSync(envPath).mode & 0o777, 0o600);
      assert.equal(envText, API_KEY_LINE + "\n");
      assert.equal(envText.trimEnd().split("\n").length, 1);
      assert.equal(JSON.stringify(result).includes(API_KEY_VALUE), false);
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("ensureProjectHome leaves config.yaml untouched when the content matches", () => {
  const root = tempDir();
  try {
    withForceHome(root, () => {
      const mainEnv = join(root, "main.env");
      writeFileSync(mainEnv, API_KEY_LINE + "\n");
      const opts = { repo: "/repos/demo", id: "proj2", cfg: defaultCfg(), mainEnvFile: mainEnv };
      const first = ensureProjectHome(opts);
      const configPath = join(first.home, "config.yaml");
      const old = new Date("2000-01-01T00:00:00Z");
      utimesSync(configPath, old, old);
      const before = statSync(configPath).mtimeMs;
      const textBefore = readFileSync(configPath, "utf8");

      const second = ensureProjectHome(opts);
      assert.equal(second.configHash, first.configHash);
      assert.equal(statSync(configPath).mtimeMs, before);
      assert.equal(readFileSync(configPath, "utf8"), textBefore);
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("ensureProjectHome throws when the API key is missing", () => {
  const root = tempDir();
  try {
    withForceHome(root, () => {
      const mainEnv = join(root, "main.env");
      writeFileSync(mainEnv, "OTHER=1\n");
      assert.throws(
        () =>
          ensureProjectHome({
            repo: "/repos/demo",
            id: "proj3",
            cfg: defaultCfg(),
            mainEnvFile: mainEnv,
          }),
        (error: unknown) =>
          error instanceof ConfigError && error.message === "OPENCODE_GO_API_KEY missing",
      );
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("ensureProjectHome refuses a symlinked config.yaml", () => {
  const root = tempDir();
  try {
    withForceHome(root, () => {
      const mainEnv = join(root, "main.env");
      writeFileSync(mainEnv, API_KEY_LINE + "\n");
      const home = projectHermesHome("proj4");
      mkdirSync(home, { recursive: true, mode: 0o700 });
      writeFileSync(join(root, "target.yaml"), "x\n");
      symlinkSync(join(root, "target.yaml"), join(home, "config.yaml"));
      assert.throws(
        () =>
          ensureProjectHome({
            repo: "/repos/demo",
            id: "proj4",
            cfg: defaultCfg(),
            mainEnvFile: mainEnv,
          }),
        /symlink/,
      );
      assert.equal(readFileSync(join(root, "target.yaml"), "utf8"), "x\n");
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

const CTX: PolicyCtx = {
  repo: "/repos/demo",
  id: "proj1",
  home: "/force/hermes/projects/proj1",
  runDir: "/force/runs/r1",
  forceHome: "/force",
  userHome: "/Users/u",
  otherRepos: ["/repos/beta"],
  otherHomes: ["/force/hermes/projects/beta"],
  allowDomains: ["registry.npmjs.org"],
  leasePaths: ["/force/hermes/projects/proj1/installs/a/.install.lock"],
};

test("findLeasePaths lists existing lease paths sorted", () => {
  const root = tempDir();
  try {
    const home = join(root, "home");
    mkdirSync(join(home, "installs", "a", "pm-runtime", "generations", "g1"), { recursive: true });
    mkdirSync(join(home, "installs", "a", "environments", "e1"), { recursive: true });
    mkdirSync(join(home, "installs", "b"), { recursive: true });
    const wanted = [
      join(home, "installs", "a", ".install.lock"),
      join(home, "installs", "a", "pm-runtime", ".prepare.lock"),
      join(home, "installs", "a", "pm-runtime", "generations", "g1", ".leases"),
      join(home, "installs", "a", "environments", "e1", ".leases"),
      join(home, "installs", "a", "environments", "e1", ".lease-managed"),
    ];
    for (const path of wanted) writeFileSync(path, "");
    assert.deepEqual(findLeasePaths(home), [...wanted].sort());
    assert.deepEqual(findLeasePaths(join(root, "missing")), []);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("writableSet and denyReadSet follow the isolation policy", () => {
  const writable = writableSet(CTX);
  assert.deepEqual(writable.slice(0, 3), [
    "/repos/demo",
    "/force/runs/r1/shim",
    "/force/worker-state/proj1",
  ]);
  assert.ok(writable.includes("/force/slots"));
  assert.ok(writable.includes("/force/hermes/projects/proj1/logs"));
  assert.ok(writable.includes("/force/hermes/projects/proj1/spawn-ledger.json"));
  assert.ok(writable.includes("/force/hermes/projects/proj1/spawn-ledger.json.lock"));
  assert.ok(writable.includes(CTX.leasePaths[0]));
  assert.ok(writable.every((path) => !path.startsWith("/Users/u/.hermes")));

  const denied = denyReadSet(CTX);
  assert.ok(denied.includes("/Users/u/.hermes/.env"));
  assert.ok(denied.includes("/Users/u/.hermes/gateway.sock"));
  assert.ok(denied.includes("/Users/u/.hermes/SOUL.md"));
  assert.ok(denied.includes("/Users/u/.ssh"));
  assert.ok(denied.includes("/Users/u/.config/gh"));
  assert.ok(denied.includes("/Users/u/.claude.json"));
  assert.ok(denied.includes("/Users/u/.codex"));
  assert.ok(denied.includes("/force/force.db"));
  assert.ok(denied.includes("/force/force.db-wal"));
  assert.ok(denied.includes("/force/force.db-shm"));
  assert.ok(denied.includes("/repos/beta"));
  assert.ok(denied.includes("/force/hermes/projects/beta"));
});

test("claudeSettings keeps main-home .hermes out of allowWrite and allows the gateway socket", () => {
  const settings = claudeSettings(CTX);
  const filesystem = settings.sandbox.filesystem;
  assert.equal(settings.sandbox.enabled, true);
  assert.equal(settings.sandbox.autoAllowBashIfSandboxed, true);
  assert.equal(settings.sandbox.allowUnsandboxedCommands, false);
  assert.ok(filesystem.allowWrite.every((path) => !path.includes("/.hermes/")));
  assert.ok(!filesystem.allowWrite.some((path) => path.startsWith("/Users/u/.hermes")));
  assert.ok(filesystem.allowWrite.includes("/repos/demo"));
  assert.ok(filesystem.allowWrite.includes(CTX.leasePaths[0]));
  assert.deepEqual(filesystem.denyWrite, [
    "/repos/demo/dream_build.md",
    "/force/runs/r1/plan-tools",
    "/force/hermes/projects/proj1/config.yaml",
    "/force/hermes/projects/proj1/.env",
    "/force/hermes/projects/proj1/SOUL.md",
    "/force/hermes/projects/proj1/hooks",
    "/force/hermes/projects/proj1/plugins",
    "/force/hermes/projects/proj1/skills",
  ]);
  assert.ok(!filesystem.denyWrite.includes("/force/hermes/projects/proj1/installs"));
  assert.ok(filesystem.denyRead.includes("/Users/u/.hermes/.env"));
  assert.deepEqual(settings.sandbox.network.allowedDomains, [
    "localhost",
    "127.0.0.1",
    "registry.npmjs.org",
  ]);
  assert.deepEqual(settings.sandbox.network.allowUnixSockets, [
    "/force/hermes/projects/proj1/gateway.sock",
  ]);
  assert.equal(settings.sandbox.network.allowLocalBinding, true);
  assert.deepEqual(settings.permissions.deny, [
    "Bash(git push:*)",
    "Bash(sudo:*)",
    "Read(/Users/u/.ssh/**)",
    "Read(/Users/u/.hermes/.env)",
    "Read(/Users/u/.aws/**)",
    "Read(/force/force.db)",
  ]);
});

test("codexArgs emits only -c pairs and no sandbox bypass flag", () => {
  const args = codexArgs(CTX);
  assert.equal(args.length % 2, 0);
  for (let index = 0; index < args.length; index += 2) {
    assert.equal(args[index], "-c");
  }
  assert.equal(args.some((arg) => arg === "-s" || arg === "--sandbox"), false);
  assert.doesNotThrow(() => assertNoBypass(args));

  const joined = args.join("\n");
  assert.ok(joined.includes('default_permissions="force"'));
  assert.ok(joined.includes("features.network_proxy=true"));
  assert.ok(joined.includes('":minimal"="read"'));
  assert.ok(joined.includes('":workspace_roots"={"."="write"}'));
  assert.ok(joined.includes('"/repos/demo"="write"'));
  assert.ok(joined.includes('"/force/hermes/projects/proj1/config.yaml"="read"'));
  assert.ok(joined.includes('"/force/hermes/projects/proj1/.env"="read"'));
  assert.ok(joined.includes('"/Users/u/.hermes/.env"="deny"'));
  assert.ok(joined.includes('"/repos/beta"="deny"'));
  assert.ok(
    joined.includes(
      'permissions.force.network.domains={"localhost"="allow","127.0.0.1"="allow","registry.npmjs.org"="allow"}',
    ),
  );
  assert.ok(
    joined.includes(
      'permissions.force.network.unix_sockets={"/force/hermes/projects/proj1/gateway.sock"="allow"}',
    ),
  );
});

test("tomlString escapes quotes and backslashes and rejects control chars", () => {
  assert.equal(tomlString("plain"), '"plain"');
  assert.equal(tomlString('a"b\\c'), '"a\\"b\\\\c"');
  assert.throws(() => tomlString("line\nbreak"));
  assert.throws(() => tomlString("tab\there"));
});

test("assertNoBypass rejects every forbidden token", () => {
  const forbidden = [
    "--dangerously-skip-permissions",
    "--dangerously-bypass-approvals-and-sandbox",
    "bypassPermissions",
    "--danger-full-access",
    "--yolo",
    "-s",
    "--sandbox",
  ];
  for (const token of forbidden) {
    assert.throws(() => assertNoBypass(["claude", token]), token);
  }
  assert.doesNotThrow(() => assertNoBypass(["claude", "-p", "hello"]));
});

test("a live gateway keeps its configuration and credentials, and mismatches fail closed", () => {
  const root = tempDir();
  try {
    withForceHome(root, () => {
      const mainEnvFile = join(root, "main.env");
      writeFileSync(mainEnvFile, API_KEY_LINE + "\n");
      const options = { repo: "/repos/demo", id: "live-project", cfg: defaultCfg(), mainEnvFile: mainEnvFile };
      const prepared = ensureProjectHome(options);
      writeFileSync(join(prepared.home, "gateway_state.json"), JSON.stringify({
        pid: process.pid, start_time: 1, hermes_home: prepared.home, gateway_state: "running",
      }));
      const before = statSync(join(prepared.home, ".env")).mtimeMs;
      assert.deepEqual(ensureProjectHome(options), prepared);
      assert.equal(statSync(join(prepared.home, ".env")).mtimeMs, before);
      const different = defaultCfg();
      different.worker.memoryMb = 1024;
      assert.throws(() => ensureProjectHome({ ...options, cfg: different }), /Refusing to rewrite/);
      writeFileSync(mainEnvFile, "OPENCODE_GO_API_KEY=rotated-fixture-key\n");
      assert.throws(() => ensureProjectHome(options), /Refusing to rewrite/);
      assert.equal(readFileSync(join(prepared.home, ".env"), "utf8"), API_KEY_LINE + "\n");
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
