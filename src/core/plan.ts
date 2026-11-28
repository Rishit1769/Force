import { createHash } from "node:crypto";
import { join } from "node:path";
import { forceHome } from "./paths.ts";
import { readFileBytesInside } from "./safefs.ts";
import type { Spec } from "./spec.ts";

export type WorkState = "pending" | "running" | "blocked" | "verified";
export interface PlanSource { startLine: number; endLine: number }
export interface PlanRequirement {
  id: string;
  description: string;
  source: PlanSource;
}
export interface PlanCondition extends PlanRequirement {
  requirementIds: string[];
  checkIds: string[];
}
export interface PlanCheck {
  id: string;
  command: string;
  kind: "test" | "quality" | "security" | "acceptance";
}
export interface PlanTask {
  id: string;
  description: string;
  state: WorkState;
  components: string[];
  requirementIds: string[];
  commits: string[];
  evidence: string[];
}
export interface PlanPhase {
  id: string;
  description: string;
  state: WorkState;
  dependsOn: string[];
  tasks: PlanTask[];
}
export interface ImplementationPlan {
  version: 1;
  specHash: string;
  reviewedThroughLine: number;
  state: "draft" | "active" | "ready_for_verification";
  requirements: PlanRequirement[];
  exclusions: (PlanRequirement & { reason: string })[];
  phases: PlanPhase[];
  conditions: PlanCondition[];
  checks: PlanCheck[];
  blockers: string[];
  ambiguities: string[];
}

export interface CompletionReceipt {
  runId: string;
  specHash: string;
  planHash: string;
  head: string;
  checkIds: string[];
  at: string;
}

export const PLAN_FILE = "implementation-plan.json";
export const MAX_PLAN_BYTES = 12 * 1024 * 1024;

export function planDirectory(projectId: string, specHash: string, home = forceHome()): string {
  if (!/^[a-f0-9]{12}$/.test(projectId) || !/^[a-f0-9]{64}$/.test(specHash)) {
    throw new Error("Invalid project or specification identifier.");
  }
  return join(home, "plans", projectId, specHash);
}

export function specLineCount(spec: Spec): number {
  return spec.text.split(/\r?\n/).length;
}

class PlanError extends Error {}

function requirePlan(condition: unknown, message: string): asserts condition {
  if (!condition) throw new PlanError(message);
}

function record(value: unknown, name: string): Record<string, unknown> {
  requirePlan(typeof value === "object" && value !== null && !Array.isArray(value), `${name} must be an object.`);
  return value as Record<string, unknown>;
}

function string(value: unknown, name: string): string {
  requirePlan(typeof value === "string" && value.trim() !== "" && !value.includes("\0"), `${name} must be nonempty text.`);
  return value;
}

function array(value: unknown, name: string): unknown[] {
  requirePlan(Array.isArray(value) && value.length <= 20_000, `${name} must be an array with at most 20,000 entries.`);
  return value;
}

function strings(value: unknown, name: string): string[] {
  return array(value, name).map((entry) => string(entry, name));
}

function state(value: unknown): WorkState {
  requirePlan(value === "pending" || value === "running" || value === "blocked" || value === "verified", "Invalid task or phase state.");
  return value;
}

function index<T extends { id: string }>(items: T[], name: string): Map<string, T> {
  const result = new Map<string, T>();
  for (const item of items) {
    const key = item.id.toUpperCase();
    requirePlan(/^[a-z0-9][a-z0-9_.-]{0,79}$/i.test(item.id) && !result.has(key), `Invalid or duplicate ${name} ID.`);
    result.set(key, item);
  }
  return result;
}

function validateIds(ids: string[], members: ReadonlyMap<string, unknown>, name: string): void {
  requirePlan(ids.length > 0 && new Set(ids.map((id) => id.toUpperCase())).size === ids.length &&
    ids.every((id) => members.has(id.toUpperCase())), `Invalid, empty or duplicate ${name} references.`);
}

export function parsePlan(raw: string, spec: Spec): ImplementationPlan {
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    throw new PlanError("Implementation plan contains invalid JSON.");
  }
  const doc = record(json, "Implementation plan");
  requirePlan(doc.version === 1 && doc.specHash === spec.hash && spec.statusApproved, "Plan version or approved specification hash does not match.");
  const lineCount = specLineCount(spec);
  const reviewed = doc.reviewedThroughLine;
  requirePlan(typeof reviewed === "number" && Number.isInteger(reviewed) && reviewed >= 0 && reviewed <= lineCount,
    "Reviewed line must be within the specification.");
  requirePlan(doc.state === "draft" || doc.state === "active" || doc.state === "ready_for_verification", "Invalid implementation plan state.");
  // v1 writers used active for interrupted planning. Read partial legacy plans
  // as checkpoints; a completion request always requires the full review.
  const planState = doc.state === "active" && reviewed < lineCount ? "draft" : doc.state;
  requirePlan(planState === "draft" || reviewed === lineCount, "Plan must record review through the last specification line.");

  const parseRequirement = (entry: unknown): PlanRequirement => {
    const item = record(entry, "Source item");
    const source = record(item.source, "Source reference");
    const { startLine, endLine } = source;
    requirePlan(typeof startLine === "number" && Number.isInteger(startLine) &&
      typeof endLine === "number" && Number.isInteger(endLine) &&
      startLine >= 1 && endLine >= startLine && endLine <= lineCount,
    "Source reference must be an inclusive range inside the specification.");
    return { id: string(item.id, "ID"), description: string(item.description, "Description"), source: { startLine, endLine } };
  };
  const requirements = array(doc.requirements, "Requirements").map(parseRequirement);
  const exclusions = array(doc.exclusions, "Exclusions").map((entry) => ({
    ...parseRequirement(entry), reason: string(record(entry, "Exclusion").reason, "Exclusion reason"),
  }));
  const knownRequirements = index(requirements, "requirement");
  const reviewedRequirements = index([...requirements, ...exclusions], "requirement or exclusion");
  const conditions = array(doc.conditions, "Acceptance conditions").map((entry) => {
    const item = record(entry, "Acceptance condition");
    return { ...parseRequirement(item), requirementIds: strings(item.requirementIds, "Condition requirements"),
      checkIds: strings(item.checkIds, "Condition checks") };
  });
  const knownConditions = index(conditions, "condition");
  for (const [items, mapped] of (planState === "draft" ? [] : [[spec.requirements, reviewedRequirements], [spec.acceptance, knownConditions]] as const)) {
    for (const item of items) {
      const source = mapped.get(item.id.toUpperCase())?.source;
      requirePlan(source !== undefined && source.startLine <= item.line && source.endLine >= item.line,
        `Plan is missing a source reference for ${item.id} at specification line ${item.line}.`);
    }
  }

  const checks = array(doc.checks, "Checks").map((entry): PlanCheck => {
    const item = record(entry, "Check");
    const { kind } = item;
    requirePlan(kind === "test" || kind === "quality" || kind === "security" || kind === "acceptance", "Invalid check kind.");
    const command = string(item.command, "Verification command");
    requirePlan(command.length <= 16_384, "Verification command exceeds 16 KiB.");
    requirePlan(!/^(?:true|:|exit\s+0|\/bin\/true)\s*;?$/i.test(command.trim()), "Verification needs a substantive command.");
    return { id: string(item.id, "Check ID"), kind, command };
  });
  const knownChecks = index(checks, "check");
  const acceptedRequirements = new Set<string>();
  const acceptanceChecks = new Set<string>();
  for (const condition of conditions) {
    validateIds(condition.requirementIds, knownRequirements, "condition requirement");
    if (condition.checkIds.length > 0) validateIds(condition.checkIds, knownChecks, "condition check");
    for (const id of condition.requirementIds) acceptedRequirements.add(id.toUpperCase());
    for (const id of condition.checkIds) acceptanceChecks.add(id.toUpperCase());
  }

  const phases = array(doc.phases, "Phases").map((entry): PlanPhase => {
    const phase = record(entry, "Phase");
    const tasks = array(phase.tasks, "Tasks").map((task): PlanTask => {
      const item = record(task, "Task");
      const requirementIds = strings(item.requirementIds, "Task requirements");
      validateIds(requirementIds, knownRequirements, "task requirement");
      const components = strings(item.components, "Affected components");
      const commits = strings(item.commits, "Task commits");
      const evidence = strings(item.evidence, "Task evidence");
      const taskState = state(item.state);
      requirePlan(components.length > 0, "Each task must name its affected components.");
      requirePlan(commits.every((sha) => /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(sha)), "Task commits must be full Git object IDs.");
      requirePlan(taskState !== "verified" || (commits.length > 0 && evidence.length > 0), "Verified tasks need commit IDs and evidence.");
      return { id: string(item.id, "Task ID"), description: string(item.description, "Task description"),
        state: taskState, components, requirementIds, commits, evidence };
    });
    const phaseState = state(phase.state);
    requirePlan((planState === "draft" || tasks.length > 0) && (phaseState !== "verified" || (tasks.length > 0 && tasks.every((task) => task.state === "verified"))), "A phase needs tasks and can only be verified after its tasks.");
    return { id: string(phase.id, "Phase ID"), description: string(phase.description, "Phase description"),
      state: phaseState, dependsOn: strings(phase.dependsOn, "Phase dependencies"), tasks };
  });
  const knownPhases = index(phases, "phase");
  const tasks = phases.flatMap((phase) => phase.tasks);
  index(tasks, "task");
  const plannedRequirements = new Set(tasks.flatMap((task) => task.requirementIds.map((id) => id.toUpperCase())));
  requirePlan(planState === "draft" || (requirements.length > 0 && requirements.every((req) => plannedRequirements.has(req.id.toUpperCase()))), "Every applicable requirement needs a task.");

  // Process the dependency graph without recursion, including long phase chains.
  const dependents = new Map<string, PlanPhase[]>();
  const pending = new Map<PlanPhase, number>();
  const ordered = phases.filter((phase) => phase.dependsOn.length === 0);
  for (const phase of phases) {
    pending.set(phase, phase.dependsOn.length);
    if (phase.dependsOn.length > 0) validateIds(phase.dependsOn, knownPhases, "phase dependency");
    for (const dependency of phase.dependsOn) {
      const id = dependency.toUpperCase();
      const children = dependents.get(id) ?? [];
      children.push(phase);
      dependents.set(id, children);
      requirePlan(phase.state === "pending" || phase.state === "blocked" || knownPhases.get(id)?.state === "verified",
        "A phase with unfinished dependencies cannot be running or verified.");
    }
  }
  for (let cursor = 0; cursor < ordered.length; cursor++) {
    for (const child of dependents.get(ordered[cursor].id.toUpperCase()) ?? []) {
      const remaining = pending.get(child)! - 1;
      pending.set(child, remaining);
      if (remaining === 0) ordered.push(child);
    }
  }
  requirePlan(ordered.length === phases.length, "Phase dependencies contain a cycle.");

  const blockers = strings(doc.blockers, "Blockers");
  const ambiguities = strings(doc.ambiguities, "Ambiguities");
  if (doc.state === "ready_for_verification") {
    requirePlan(blockers.length === 0 && ambiguities.length === 0 && phases.every((phase) => phase.state === "verified"),
      "Verification requires finished phases and no unresolved blockers or ambiguities.");
    requirePlan(conditions.length > 0 && conditions.every((condition) => condition.checkIds.length > 0) &&
      requirements.every((req) => acceptedRequirements.has(req.id.toUpperCase())) && checks.some((check) => check.kind === "test" && acceptanceChecks.has(check.id.toUpperCase())),
    "Verification requires acceptance checks covering every applicable requirement and an executable test.");
    for (const command of spec.requiredCommands) {
      requirePlan(checks.some((check) => check.command.split(/\n|&&/).some((line) => line.trim() === command)),
        "Plan omits an explicitly required test command from the approved specification.");
    }
  }
  return {
    version: 1, specHash: spec.hash, reviewedThroughLine: reviewed, state: planState,
    requirements, exclusions, phases, conditions, checks, blockers, ambiguities,
  };
}

export type StoredPlan =
  | { state: "missing" }
  | { state: "invalid"; reason: string }
  | { state: "valid"; plan: ImplementationPlan; hash: string };

export function readPlan(home: string, projectId: string, spec: Spec): StoredPlan {
  try {
    planDirectory(projectId, spec.hash, home);
    const path = join("plans", projectId, spec.hash, PLAN_FILE);
    const bytes = readFileBytesInside(home, path, MAX_PLAN_BYTES + 1);
    if (bytes === null) return { state: "missing" };
    requirePlan(bytes.length <= MAX_PLAN_BYTES, "Implementation plan exceeds 12 MiB.");
    const raw = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
    return { state: "valid", plan: parsePlan(raw, spec), hash: createHash("sha256").update(bytes).digest("hex") };
  } catch (error) {
    return { state: "invalid", reason: error instanceof PlanError ? error.message : "Cannot safely read implementation plan." };
  }
}
