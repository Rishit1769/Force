import { projectId } from "../src/core/paths.ts";
import { readPlan } from "../src/core/plan.ts";
import { realRoot } from "../src/core/safefs.ts";
import { readSpec } from "../src/core/spec.ts";

try {
  const { FORCE_REPO, FORCE_HOME_DIR, FORCE_PROJECT_ID, FORCE_SPEC_HASH } = process.env;
  if (FORCE_REPO === undefined || FORCE_HOME_DIR === undefined || FORCE_PROJECT_ID === undefined ||
      projectId(realRoot(FORCE_REPO)) !== FORCE_PROJECT_ID) throw new Error("Missing or invalid FORCE project context.");
  const spec = readSpec(FORCE_REPO);
  if (spec === null || !spec.statusApproved || spec.hash !== FORCE_SPEC_HASH) {
    throw new Error("Specification no longer matches the approved hash.");
  }
  const result = readPlan(FORCE_HOME_DIR, FORCE_PROJECT_ID, spec);
  if (result.state !== "valid") {
    throw new Error(result.state === "invalid" ? result.reason : "Write the implementation plan before delegation.");
  }
  if (result.plan.state !== "active" || result.plan.blockers.length > 0 || result.plan.ambiguities.length > 0) {
    throw new Error("Worker delegation requires an active plan without unresolved blockers.");
  }
  const covered = new Set(result.plan.conditions.flatMap((condition) =>
    condition.requirementIds.map((id) => id.toUpperCase())));
  if (!result.plan.requirements.every((requirement) => covered.has(requirement.id.toUpperCase()))) {
    throw new Error("Map every applicable requirement to an acceptance condition before delegation.");
  }
} catch (error) {
  process.stderr.write(`FORCE plan check failed: ${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 3;
}
