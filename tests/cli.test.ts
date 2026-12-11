import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync, execFileSync } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const BIN = join(ROOT, "bin", "force");

const HELP = `force <command>

Commands:
  init        Register this repository and record dream_build.md (approval happens here)
  claude.md   Write the FORCE-managed section of CLAUDE.md
  agents.md   Write the FORCE-managed section of AGENTS.md
  claude      Run Claude Code headless as orchestrator
  codex       Run Codex headless as orchestrator
  status      Show project state
  recover-worker  Inspect or recover named worker locks (dry-run by default)
  dashboard   Open the local dashboard (http://127.0.0.1:4777)
  container   'container build' creates the image for container mode (experimental)
  modes       Explain execution modes, their risks and your current settings

Run options (claude, codex):
  --checked      Claude Code permission checks, no workers (default; not for codex)
  --unattended   Bypass permission checks on this host and delegate to workers
  --container    Run in an unprivileged container, no workers (experimental;
                 also accepted by init and status)
  --fresh        Start a new agent session
  --yes          Continue when the worker quota is nearly used up

force version   Print the version
`;

function run(args: string[], cwd = ROOT, env: NodeJS.ProcessEnv = process.env) {
  return spawnSync(process.execPath, ["--no-warnings", BIN, ...args], {
    cwd,
    encoding: "utf8",
    env,
  });
}

const COMMANDS = [
  "init",
  "claude.md",
  "agents.md",
  "claude",
  "codex",
  "status",
  "recover-worker",
  "dashboard",
  "container",
  "modes",
] as const;

test("no arguments prints help and exits 0", () => {
  const r = run([]);
  assert.equal(r.status, 0);
  assert.equal(r.stdout, HELP);
  assert.equal(r.stderr, "");
});

for (const flag of ["help", "--help", "-h"]) {
  test(`force ${flag} prints help and exits 0`, () => {
    const r = run([flag]);
    assert.equal(r.status, 0);
    assert.equal(r.stdout, HELP);
    assert.equal(r.stderr, "");
  });
}

for (const flag of ["version", "--version", "-v"]) {
  test(`force ${flag} prints the version and exits 0`, () => {
    const r = run([flag]);
    assert.equal(r.status, 0);
    assert.equal(r.stdout, "force 0.1.0-alpha.1\n");
    assert.equal(r.stderr, "");
  });
}

test("help lists exactly the 10 commands", () => {
  const r = run(["help"]);
  const listed = r.stdout
    .split("Run options")[0]
    .split("\n")
    .filter((line) => /^ {2}\S/.test(line))
    .map((line) => line.trim().split(/\s+/)[0]);
  assert.deepEqual(listed, [...COMMANDS]);
});

test("unknown command exits 2 with the documented message", () => {
  const r = run(["bogus"]);
  assert.equal(r.status, 2);
  assert.equal(r.stdout, "");
  assert.equal(r.stderr, "Unknown command: bogus. Run 'force help'.\n");
});

const NOT_IMPLEMENTED: readonly string[] = [];

for (const cmd of NOT_IMPLEMENTED) {
  test(`force ${cmd} is not implemented yet, exit 1`, () => {
    const r = run([cmd]);
    assert.equal(r.status, 1);
    assert.equal(r.stdout, "");
    assert.equal(r.stderr, `force ${cmd}: not implemented yet\n`);
  });
}

test("force init outside a git repo exits 2", () => {
  const plain = realpathSync(mkdtempSync(join(tmpdir(), "force-cli-")));
  try {
    const r = run(["init"], plain);
    assert.equal(r.status, 2);
    assert.equal(r.stdout, "");
    assert.equal(r.stderr, "Not a git repository.\n");
  } finally {
    rmSync(plain, { recursive: true, force: true });
  }
});

test("force claude.md and agents.md in an unregistered repo exit 3", () => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "force-cli-home-")));
  const repo = realpathSync(mkdtempSync(join(tmpdir(), "force-cli-")));
  execFileSync("git", ["init", "-q", repo], { stdio: "ignore" });
  try {
    for (const cmd of ["claude.md", "agents.md"]) {
      const r = run([cmd], repo, { ...process.env, FORCE_HOME: home });
      assert.equal(r.status, 3);
      assert.equal(r.stdout, "");
      assert.equal(r.stderr, "Run force init first.\n");
    }
  } finally {
    rmSync(home, { recursive: true, force: true });
    rmSync(repo, { recursive: true, force: true });
  }
});

test("force claude and codex in an unregistered repo exit 3", () => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "force-cli-home-")));
  const repo = realpathSync(mkdtempSync(join(tmpdir(), "force-cli-")));
  execFileSync("git", ["init", "-q", repo], { stdio: "ignore" });
  try {
    for (const cmd of ["claude", "codex"]) {
      const r = run([cmd], repo, { ...process.env, FORCE_HOME: home });
      assert.equal(r.status, 3);
      assert.equal(r.stdout, "");
      assert.equal(r.stderr, "Run force init first.\n");
    }
  } finally {
    rmSync(home, { recursive: true, force: true });
    rmSync(repo, { recursive: true, force: true });
  }
});

test("force status with an empty registry exits 0", () => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "force-cli-home-")));
  const plain = realpathSync(mkdtempSync(join(tmpdir(), "force-cli-")));
  try {
    const r = run(["status"], plain, { ...process.env, FORCE_HOME: home });
    assert.equal(r.status, 0);
    assert.equal(r.stdout, "No projects registered.\n");
    assert.equal(r.stderr, "");
  } finally {
    rmSync(home, { recursive: true, force: true });
    rmSync(plain, { recursive: true, force: true });
  }
});
