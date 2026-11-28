import { createHash } from "node:crypto";
import { lstatSync } from "node:fs";
import { join } from "node:path";
import { projectId } from "../src/core/paths.ts";
import { readPlan } from "../src/core/plan.ts";
import { readFileBytesInside, realRoot } from "../src/core/safefs.ts";
import { readSpec } from "../src/core/spec.ts";

function checkRuntime(): void {
  const { HERMES_HOME, FORCE_CONFIG_HASH, FORCE_GATEWAY_PID, FORCE_GATEWAY_START } = process.env;
  if (!HERMES_HOME || !FORCE_CONFIG_HASH || !FORCE_GATEWAY_PID || !/^\d+$/.test(FORCE_GATEWAY_PID)) {
    throw new Error("Missing FORCE gateway binding.");
  }
  const pid = Number(FORCE_GATEWAY_PID);
  if (pid <= 1 || !Number.isSafeInteger(pid)) throw new Error("Invalid FORCE gateway process.");
  try {
    process.kill(pid, 0);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EPERM") throw new Error("FORCE gateway is gone.");
  }
  const ownerText = readFileBytesInside(HERMES_HOME, "gateway_state.json", 1024 * 1024);
  const owner = ownerText === null ? null : JSON.parse(ownerText.toString("utf8"));
  if (owner?.pid !== pid || owner?.start_time !== Number(FORCE_GATEWAY_START) || owner?.gateway_state !== "running" ||
      typeof owner.hermes_home !== "string" || realRoot(owner.hermes_home) !== realRoot(HERMES_HOME)) {
    throw new Error("FORCE gateway owner mismatch: expected pid " + pid + " start " + FORCE_GATEWAY_START + "; observed pid " + owner?.pid + " start " + owner?.start_time + " state " + owner?.gateway_state + ".");
  }
  const config = readFileBytesInside(HERMES_HOME, "config.yaml", 1024 * 1024);
  if (config === null || createHash("sha256").update(config).digest("hex") !== FORCE_CONFIG_HASH ||
      !lstatSync(join(HERMES_HOME, "gateway.sock")).isSocket()) {
    throw new Error("FORCE Docker configuration or dedicated gateway socket changed.");
  }
}

function checkPlan(): void {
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
  if (process.argv[2] === "--draft") {
    process.stdout.write("Plan checkpoint is readable. Delegation requires an active plan with full review and coverage.\n");
    return;
  }
  if (result.plan.state === "draft") {
    throw new Error("Draft saved through line " + result.plan.reviewedThroughLine + ". Finish and activate the plan before delegation.");
  }
  if (result.plan.state !== "active" || result.plan.blockers.length > 0 || result.plan.ambiguities.length > 0) {
    throw new Error("Worker delegation requires an active plan without unresolved blockers.");
  }
  const covered = new Set(result.plan.conditions.flatMap((condition) =>
    condition.requirementIds.map((id) => id.toUpperCase())));
  if (!result.plan.requirements.every((requirement) => covered.has(requirement.id.toUpperCase()))) {
    throw new Error("Map every applicable requirement to an acceptance condition before delegation.");
  }
}

try {
  if (process.argv[2] === "--runtime") checkRuntime();
  else checkPlan();
} catch (error) {
  process.stderr.write(`FORCE plan check failed: ${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 3;
}
