import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, chmodSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { daemonOk } from "../src/core/runtime/docker.ts";

function fakeDocker(stdout: string): string {
  const dir = mkdtempSync(join(tmpdir(), "fake-docker-"));
  const bin = join(dir, "docker");
  writeFileSync(bin, `#!/bin/sh\nprintf '%s\\n' '${stdout}'\n`);
  chmodSync(bin, 0o755);
  return bin;
}

test("daemonOk is false when docker info exits 0 with an empty ServerVersion (engine not up)", () => {
  process.env.FORCE_DOCKER = fakeDocker('""');
  try {
    assert.equal(daemonOk(), false);
  } finally {
    delete process.env.FORCE_DOCKER;
  }
});

test("daemonOk is true for a real version string", () => {
  process.env.FORCE_DOCKER = fakeDocker('"29.9.3"');
  try {
    assert.equal(daemonOk(), true);
  } finally {
    delete process.env.FORCE_DOCKER;
  }
});
