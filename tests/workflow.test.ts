import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BUNDLED_WORKFLOW, resolveWorkflow, SPEC_TEMPLATE } from "../src/core/workflow.ts";

function withHome(fn: (home: string) => void): void {
  const home = mkdtempSync(join(tmpdir(), "force-config-"));
  const previous = process.env.FORCE_HOME;
  process.env.FORCE_HOME = home;
  try {
    fn(home);
  } finally {
    if (previous === undefined) delete process.env.FORCE_HOME;
    else process.env.FORCE_HOME = previous;
    rmSync(home, { recursive: true, force: true });
  }
}

test("workflow resolution prefers FORCE_WORKFLOW, then the user file, then the bundled one", () => withHome(home => {
  assert.equal(resolveWorkflow({}).source, "bundled");
  assert.equal(resolveWorkflow({}).path, BUNDLED_WORKFLOW);
  assert.ok(readFileSync(SPEC_TEMPLATE, "utf8").includes("**Status:** DRAFT"));
  writeFileSync(join(home, "workflow.md"), "user rules\n");
  assert.equal(resolveWorkflow({}).source, "user");
  const explicit = join(home, "mine.md");
  writeFileSync(explicit, "explicit rules\n");
  const chosen = resolveWorkflow({ FORCE_WORKFLOW: explicit });
  assert.equal(chosen.source, "FORCE_WORKFLOW");
  assert.equal(chosen.text, "explicit rules\n");
  assert.match(chosen.sha256, /^[a-f0-9]{64}$/);
}));

test("a configured workflow that cannot be used never falls back", () => withHome(home => {
  assert.throws(() => resolveWorkflow({ FORCE_WORKFLOW: join(home, "absent.md") }), /file not found/);
  assert.throws(() => resolveWorkflow({ FORCE_WORKFLOW: "relative.md" }), /absolute/);
  assert.throws(() => resolveWorkflow({ FORCE_WORKFLOW: home }), /not a regular file/);
  writeFileSync(join(home, "empty.md"), "  \n");
  assert.throws(() => resolveWorkflow({ FORCE_WORKFLOW: join(home, "empty.md") }), /is empty/);
  symlinkSync(join(home, "gone.md"), join(home, "workflow.md"));
  assert.throws(() => resolveWorkflow({}), /\(user\).*file not found/);
  rmSync(join(home, "workflow.md"));
  mkdirSync(join(home, "workflow.md"));
  assert.throws(() => resolveWorkflow({}), /not a regular file/);
  if (process.getuid?.() !== 0) {
    const locked = join(home, "locked.md");
    writeFileSync(locked, "x");
    chmodSync(locked, 0o000);
    assert.throws(() => resolveWorkflow({ FORCE_WORKFLOW: locked }), /permission denied/);
  }
}));

test("no source file depends on a personal workflow directory", () => {
  const root = new URL("../", import.meta.url);
  const files = ["src", "runtime", "workflow", "bin"].flatMap(dir =>
    readdirSync(new URL(dir + "/", root), { recursive: true, withFileTypes: true })
      .filter(entry => entry.isFile()).map(entry => join(entry.parentPath, entry.name)));
  for (const file of files) assert.doesNotMatch(readFileSync(file, "utf8"), /ds-lab|\/Users\//, file);
});
