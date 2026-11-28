import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const BIN = join(ROOT, "bin", "force");

const HELP = `force <command>

Commands:
  init        Register this repository and record dream_build.md (approval happens here)
  claude.md   Write the FORCE-managed section of CLAUDE.md
  agents.md   Write the FORCE-managed section of AGENTS.md
  claude      Run Claude Code headless as orchestrator (isolated DeepSeek workers)
  codex       Run Codex headless as orchestrator (isolated DeepSeek workers)
  status      Show project state
  dashboard   Open the local dashboard (http://127.0.0.1:4777)

force version   Print the version
`;

function run(args: string[]) {
  return spawnSync(process.execPath, ["--no-warnings", BIN, ...args], {
    cwd: ROOT,
    encoding: "utf8",
  });
}

const COMMANDS = [
  "init",
  "claude.md",
  "agents.md",
  "claude",
  "codex",
  "status",
  "dashboard",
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
    assert.equal(r.stdout, "force 0.1.0\n");
    assert.equal(r.stderr, "");
  });
}

test("help lists exactly the 7 commands", () => {
  const r = run(["help"]);
  const listed = r.stdout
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

for (const cmd of COMMANDS) {
  test(`force ${cmd} is not implemented yet, exit 1`, () => {
    const r = run([cmd]);
    assert.equal(r.status, 1);
    assert.equal(r.stdout, "");
    assert.equal(r.stderr, `force ${cmd}: not implemented yet\n`);
  });
}
