import { test } from "node:test";
import assert from "node:assert/strict";
import { homedir } from "node:os";
import { join } from "node:path";
import { forceHome, projectId } from "../src/core/paths.ts";

test("forceHome defaults to ~/.force", () => {
  const saved = process.env.FORCE_HOME;
  delete process.env.FORCE_HOME;
  try {
    assert.equal(forceHome(), join(homedir(), ".force"));
  } finally {
    if (saved !== undefined) process.env.FORCE_HOME = saved;
  }
});

test("forceHome honours the FORCE_HOME override", () => {
  const saved = process.env.FORCE_HOME;
  process.env.FORCE_HOME = "/tmp/force-test-home";
  try {
    assert.equal(forceHome(), "/tmp/force-test-home");
  } finally {
    if (saved === undefined) delete process.env.FORCE_HOME;
    else process.env.FORCE_HOME = saved;
  }
});

test("projectId is 12 hex chars and deterministic", () => {
  const a = projectId("/a");
  assert.match(a, /^[0-9a-f]{12}$/);
  assert.equal(a.length, 12);
  assert.equal(projectId("/a"), a);
  assert.notEqual(projectId("/b"), a);
});
