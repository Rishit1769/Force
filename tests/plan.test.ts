import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { parsePlan, planDirectory, PLAN_FILE, readPlan } from "../src/core/plan.ts";
import { readSpec } from "../src/core/spec.ts";
import { fixturePlan } from "./fixtures/plan.ts";

const id = "0123456789ab";

test("distributed conditions and a derived dependency plan validate without numbered phases", (t) => {
  const root = mkdtempSync(join(tmpdir(), "force-plan-test-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  writeFileSync(join(root, "dream_build.md"), [
    "Status: APPROVED",
    "# Persistence",
    "Store records locally.",
    "When restarted, all records are available.",
    "# Limits",
    "Refuse oversized records.",
  ].join("\n"));
  const spec = readSpec(root)!;
  const plan = fixturePlan(spec);
  plan.requirements[0].source = { startLine: 3, endLine: 3 };
  plan.conditions[0].source = { startLine: 4, endLine: 4 };
  plan.conditions.push({ ...plan.conditions[0], id: "A-2", source: { startLine: 6, endLine: 6 } });
  plan.phases.push({
    ...plan.phases[0], id: "limits", dependsOn: ["bootstrap"],
    tasks: [{ ...plan.phases[0].tasks[0], id: "limit-records" }],
  });
  assert.deepEqual(spec.phases, []);
  assert.deepEqual(spec.acIds, []);
  assert.equal(parsePlan(JSON.stringify(plan), spec).conditions.length, 2);

  const dir = planDirectory(id, spec.hash, root);
  mkdirSync(dir, { recursive: true });
  assert.deepEqual(readPlan(root, id, spec), { state: "missing" });
  writeFileSync(join(dir, PLAN_FILE), JSON.stringify(plan));
  assert.equal(readPlan(root, id, spec).state, "valid");
  plan.phases[0].dependsOn = ["limits"];
  assert.throws(() => parsePlan(JSON.stringify(plan), spec), /cycle/);
  plan.phases[0].dependsOn = [];
  plan.specHash = "0".repeat(64);
  assert.throws(() => parsePlan(JSON.stringify(plan), spec), /hash/);

  rmSync(join(dir, PLAN_FILE));
  symlinkSync(join(root, "dream_build.md"), join(dir, PLAN_FILE));
  assert.equal(readPlan(root, id, spec).state, "invalid");
});

test("completion requires test checks, source coverage, receipts from Git and resolved ambiguities", (t) => {
  const root = mkdtempSync(join(tmpdir(), "force-plan-test-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  writeFileSync(join(root, "dream_build.md"), "Status: APPROVED\n- FR-1: Store data.\n- AC-1: Read stored data.\n");
  const spec = readSpec(root)!;
  const head = "a".repeat(40);
  const plan = fixturePlan(spec, head);
  assert.equal(parsePlan(JSON.stringify(plan), spec).state, "ready_for_verification");

  for (const [change, message] of [
    [{ ...plan, conditions: [] }, /missing a source reference for AC-1/],
    [{ ...plan, blockers: ["Credentials required"] }, /unresolved blockers/],
    [{ ...plan, checks: [{ ...plan.checks[0], kind: "security" }] }, /executable test/],
    [{ ...plan, checks: [], conditions: [{ ...plan.conditions[0], checkIds: [] }] }, /acceptance checks/],
    [{ ...plan, reviewedThroughLine: 1 }, /last specification line/],
  ] as const) {
    assert.throws(() => parsePlan(JSON.stringify(change), spec), message);
  }
  plan.phases[0].tasks[0].commits = [];
  assert.throws(() => parsePlan(JSON.stringify(plan), spec), /commit IDs/);
});
