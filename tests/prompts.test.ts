import { test } from "node:test";
import assert from "node:assert/strict";
import { renderPrompt, type PromptArgs } from "../src/core/prompts.ts";

const args: PromptArgs = {
  kind: "start",
  orchestrator: "claude",
  repo: "/tmp/demo-repo",
  name: "demo",
  specHash: "0123456789abcdef".repeat(4),
  planPath: "/tmp/force/plans/implementation-plan.json",
  planGuide: "/tmp/force/docs/implementation-plan.md",
  planValidation: "missing",
  workerRunner: "/tmp/force/run-worker.sh",
  workerEffort: "low",
  workerProof: "Local host execution; no hard filesystem or network isolation.",
  workflowPath: "/tmp/force/runs/r1/workflow.md",
  delegation: true,
  webTools: false,
};

test("start prompt requires full coverage and a validated plan before workers", () => {
  const prompt = renderPrompt(args);
  assert.match(prompt, /project demo/);
  assert.ok(prompt.includes(args.specHash));
  assert.ok(prompt.includes(args.planPath));
  assert.ok(prompt.includes(args.planGuide));
  assert.match(prompt, /entire approved specification/);
  assert.match(prompt, /implementation dependency guidance/);
  assert.match(prompt, /FORCE_PLAN_VALIDATOR/);
  assert.ok(prompt.includes(args.workerRunner));
  assert.ok(prompt.includes(args.workerProof));
  assert.match(prompt, /BLOCKED: <reason>/);
  assert.match(prompt, /Preserve dream_build\.md exactly/);
  assert.doesNotMatch(prompt, /§\d|Status to COMPLETE|Resuming after/);
});

test("resume prompt carries the run evidence and the same plan across orchestrators", () => {
  const prompt = renderPrompt({
    ...args,
    kind: "resume",
    orchestrator: "codex",
    planValidation: "valid",
    recovery: "## Recovery report\n- git: main @ abc1234; 2 dirty file(s)",
    prevRun: { id: "r7", state: "failed", exitCode: 1 },
  });
  assert.match(prompt, /^Resuming after failed \(previous run r7, exit 1\)/);
  assert.match(prompt, /## Recovery report/);
  assert.match(prompt, /Review any dirty files before anything else/);
  assert.ok(prompt.includes(args.planPath));
  assert.match(prompt, /At launch the plan was valid/);
});

test("the prompt references the resolved workflow and drops workers when checks apply", () => {
  const delegated = renderPrompt(args);
  assert.ok(delegated.includes(args.workflowPath));
  assert.doesNotMatch(delegated, /ds-lab/);
  assert.match(delegated, /Workers have no web or browser tools/);
  assert.match(renderPrompt({ ...args, webTools: true }), /Workers have web and browser tools/);
  const checked = renderPrompt({ ...args, delegation: false });
  assert.ok(!checked.includes(args.workerRunner));
  assert.match(checked, /Implement each task yourself/);
});
