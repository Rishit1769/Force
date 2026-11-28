import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { safeScan } from "../src/core/scan.ts";

function makeRepo(): { root: string; cleanup: () => void } {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "force-scan-")));
  execFileSync("git", ["init", "-q", root], { stdio: "ignore" });
  return { root, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

test("safeScan excludes secrets, gitignored trees and symlinks", () => {
  const { root, cleanup } = makeRepo();
  try {
    writeFileSync(
      join(root, "package.json"),
      JSON.stringify({ name: "fixture", scripts: { test: "node --test" } }),
    );
    writeFileSync(join(root, "pnpm-lock.yaml"), "lockfileVersion: '9.0'\n");
    writeFileSync(join(root, ".gitignore"), "big/\n");
    writeFileSync(join(root, ".env"), "SECRET=abcdefgh12345\n");
    mkdirSync(join(root, "secrets"));
    writeFileSync(join(root, "secrets", "x.key"), "PRIVATE\n");
    mkdirSync(join(root, "src"));
    writeFileSync(join(root, "src", "a.ts"), "export const a = 1;\n");
    mkdirSync(join(root, "big"));
    writeFileSync(join(root, "big", "huge.bin"), "x".repeat(4096));
    symlinkSync("/etc", join(root, "link"));

    const scan = safeScan(root);

    assert.equal(scan.files, 4);
    assert.ok(scan.bytes > 0);
    assert.deepEqual(scan.byExt, { "": 1, ".json": 1, ".ts": 1, ".yaml": 1 });
    assert.equal(Object.hasOwn(scan.byExt, ".env"), false);
    assert.deepEqual(scan.stack, ["node"]);
    assert.equal(scan.testCommand, "pnpm test");
    assert.equal(scan.truncated, false);
  } finally {
    cleanup();
  }
});

test("safeScan falls back to npm test without a pnpm lockfile", () => {
  const { root, cleanup } = makeRepo();
  try {
    writeFileSync(join(root, "package.json"), JSON.stringify({ scripts: { test: "vitest" } }));
    assert.equal(safeScan(root).testCommand, "npm test");
  } finally {
    cleanup();
  }
});

test("safeScan detects python and pytest when there is no package.json", () => {
  const { root, cleanup } = makeRepo();
  try {
    writeFileSync(join(root, "pyproject.toml"), "[project]\nname = 'x'\n");
    writeFileSync(join(root, "main.py"), "print(1)\n");
    const scan = safeScan(root);
    assert.deepEqual(scan.stack, ["python"]);
    assert.equal(scan.testCommand, "pytest");
  } finally {
    cleanup();
  }
});

test("safeScan reports no stack and no test command for a bare repo", () => {
  const { root, cleanup } = makeRepo();
  try {
    writeFileSync(join(root, "README.md"), "# x\n");
    const scan = safeScan(root);
    assert.deepEqual(scan.stack, []);
    assert.equal(scan.testCommand, null);
  } finally {
    cleanup();
  }
});
