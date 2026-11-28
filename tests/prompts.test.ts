import { test } from "node:test";
import assert from "node:assert/strict";
import { renderPrompt } from "../src/core/prompts.ts";

const HASH = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

test("start prompt carries repo, name, hash, test command and phases", () => {
  const prompt = renderPrompt({
    kind: "start",
    orchestrator: "claude",
    repo: "/tmp/demo-repo",
    name: "demo",
    specHash: HASH,
    testCommand: "pnpm test",
    phases: ["P1", "P2", "P3"],
  });

  assert.match(prompt, /You are the orchestrator for `\/tmp\/demo-repo` \(project demo\)\./);
  assert.match(prompt, /sha256 0123456789ab/);
  assert.match(prompt, /pnpm test/);
  assert.match(prompt, /Phases: P1, P2, P3\./);
  assert.match(prompt, /docs\/review\/runs\/run-ds\.sh <ABS brief> <ABS out>/);
  assert.match(prompt, /BLOCKED: <reason>/);
  assert.match(prompt, /sha256 0123456789ab.*APPROVED/s);
  assert.doesNotMatch(prompt, /Resuming after/);
  assert.equal(prompt.includes(HASH), false, "only the 12-char hash prefix is exposed");
});

test("start prompt falls back when the test command is unknown", () => {
  const prompt = renderPrompt({
    kind: "start",
    orchestrator: "codex",
    repo: "/tmp/demo-repo",
    name: "demo",
    specHash: HASH,
    testCommand: null,
    phases: [],
  });
  assert.match(prompt, /run tests yourself: the spec's test command/);
  assert.match(prompt, /Phases: see §12 of the spec\./);
});

test("resume prompt prepends the recovery report and previous run facts", () => {
  const prompt = renderPrompt({
    kind: "resume",
    orchestrator: "codex",
    repo: "/tmp/demo-repo",
    name: "demo",
    specHash: HASH,
    testCommand: "pnpm test",
    phases: ["P1", "P2"],
    recovery: "## Recovery report\n- git: main @ abc1234; 2 dirty file(s)",
    prevRun: { id: "r7", state: "failed", exitCode: 1 },
  });

  assert.match(
    prompt,
    /^Resuming after failed \(previous run r7, exit 1\)\. FORCE reconciled the repository; this report, not your memory, is the source of truth:\n## Recovery report/,
  );
  assert.match(prompt, /2 dirty file\(s\)/);
  assert.match(prompt, /Review any dirty files before anything else; never commit unreviewed worker output\./);
  assert.match(prompt, /You are the orchestrator for `\/tmp\/demo-repo`/);
  assert.match(prompt, /sha256 0123456789ab/);
  assert.match(prompt, /pnpm test/);
});

test("resume prompt survives a missing recovery report", () => {
  const prompt = renderPrompt({
    kind: "resume",
    orchestrator: "claude",
    repo: "/tmp/demo-repo",
    name: "demo",
    specHash: HASH,
    testCommand: "pnpm test",
    phases: ["P1"],
  });
  assert.match(prompt, /^Resuming after interrupted \(previous run unknown, exit unknown\)\./);
  assert.match(prompt, /\(no recovery report available\)/);
});
