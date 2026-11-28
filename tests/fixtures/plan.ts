import type { ImplementationPlan } from "../../src/core/plan.ts";
import { specLineCount } from "../../src/core/plan.ts";
import type { Spec } from "../../src/core/spec.ts";

export function fixturePlan(spec: Spec, head?: string): ImplementationPlan {
  const done = head !== undefined;
  const requirementLine = spec.requirements[0]?.line ?? 1;
  const acceptanceLine = spec.acceptance[0]?.line ?? 1;
  const requirement = spec.requirements[0]?.id ?? "R-1";
  return {
    version: 1, specHash: spec.hash, reviewedThroughLine: specLineCount(spec), state: done ? "ready_for_verification" : "active",
    requirements: [{ id: requirement, description: "Behavior backed by local source", source: { startLine: requirementLine, endLine: requirementLine } }],
    exclusions: [],
    conditions: [{ id: spec.acIds[0] ?? "A-1", description: "The behavior passes the test",
      source: { startLine: acceptanceLine, endLine: acceptanceLine }, requirementIds: [requirement], checkIds: ["suite"] }],
    checks: [{ id: "suite", kind: "test", command: spec.testCommand ?? "node --test" }],
    phases: [{ id: "bootstrap", description: "Implement", state: done ? "verified" : "pending", dependsOn: [],
      tasks: [{ id: "implement", description: "Implement observable behavior", state: done ? "verified" : "pending",
        components: ["src"], requirementIds: [requirement], commits: done ? [head] : [], evidence: done ? ["Orchestrator ran suite, exit 0"] : [] }] }],
    blockers: [], ambiguities: [],
  };
}
