import { existsSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { lockHolder, type LockHolder } from "../core/lock.ts";
import { readPlan, type CompletionReceipt } from "../core/plan.ts";
import { committedHead } from "../core/verification.ts";
import { forceHome } from "../core/paths.ts";
import { openRegistryReadOnly, type Project, type Registry, type Run } from "../core/registry.ts";
import { readFileInside, realRoot } from "../core/safefs.ts";
import { readSpec } from "../core/spec.ts";
import { type CliIo, defaultIo } from "./init.ts";

type SpecStatus = "ok" | "changed" | "missing";

interface SpecView {
  hash: string | null;
  status: SpecStatus;
  approved: boolean;
}

interface LastRunView {
  orchestrator: string;
  startedAt: string;
  endState: string;
}

interface ProjectView {
  name: string;
  state: string;
  path: string;
  spec: SpecView;
  lock: { orchestrator: string; pid: number; since: string; alive: boolean } | null;
  phase: string;
  plan: string;
  completion: CompletionReceipt | null;
  lastRun: LastRunView | null;
}

function gitRoot(cwd: string): string | null {
  try {
    return realRoot(
      execFileSync("git", ["-C", cwd, "rev-parse", "--show-toplevel"], {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
      }).trim(),
    );
  } catch {
    return null;
  }
}

function lastDonePhase(root: string): string {
  const text = readFileInside(root, "PROGRESS.md");
  if (text === null) return "-";
  let last = "-";
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line.startsWith("|")) continue;
    const cells = line
      .replace(/^\|/, "")
      .replace(/\|$/, "")
      .split("|")
      .map((cell) => cell.trim());
    if (cells.length < 2) continue;
    // `P2 scaffold` is a common first cell; the id is the leading `P<n>`.
    const idMatch = /^(P\d+)(?:\s|$)/.exec(cells[0]);
    if (idMatch !== null && cells[1].toUpperCase() === "DONE") last = idMatch[1];
  }
  return last;
}

function lockView(holder: LockHolder | undefined): ProjectView["lock"] {
  if (holder === undefined) return null;
  return {
    orchestrator: holder.orchestrator,
    pid: holder.pid,
    since: holder.acquiredAt,
    alive: holder.alive,
  };
}

function runView(run: Run | undefined): LastRunView | null {
  if (run === undefined) return null;
  return {
    orchestrator: run.orchestrator,
    startedAt: run.startedAt,
    endState: run.endState ?? "running",
  };
}

function specView(reg: Registry, project: Project, root: string): SpecView {
  const spec = readSpec(root);
  if (spec === null) {
    return {
      hash: project.specHash === null ? null : project.specHash.slice(0, 12),
      status: "missing",
      approved: false,
    };
  }
  return {
    hash: spec.hash.slice(0, 12),
    status: project.specHash === spec.hash ? "ok" : "changed",
    approved: spec.statusApproved && reg.getApproval(project.id, spec.hash) !== undefined,
  };
}

function buildView(reg: Registry, project: Project, root: string): ProjectView {
  const spec = readSpec(root);
  const stored = spec === null ? { state: "missing" as const } : readPlan(forceHome(), project.id, spec);
  const plan = stored.state === "valid" ? stored.plan : null;
  const candidate = spec === null ? null : reg.getCompletion(project.id, spec.hash);
  const completion = project.state === "completed" && stored.state === "valid" &&
    candidate?.planHash === stored.hash && committedHead(root) === candidate.head ? candidate : null;
  return {
    name: project.name,
    state: project.state === "completed" && completion === null ? "verification required" : project.state,
    path: project.path,
    spec: specView(reg, project, root),
    lock: lockView(lockHolder(reg, project.id)),
    phase: plan?.phases.find((phase) => phase.state === "running" || phase.state === "blocked")?.id ??
      plan?.phases.findLast((phase) => phase.state === "verified")?.id ?? lastDonePhase(root),
    plan: completion !== null ? "completed" : plan?.state ?? stored.state,
    completion,
    lastRun: runView(reg.latestRun(project.id)),
  };
}

function renderSpec(spec: SpecView): string {
  return `${spec.hash ?? "-"} (${spec.status})`;
}

function renderLock(lock: ProjectView["lock"]): string {
  if (lock === null) return "none";
  return `${lock.orchestrator} pid ${lock.pid} since ${lock.since} (${lock.alive ? "alive" : "stale"})`;
}

function renderRun(run: LastRunView | null): string {
  if (run === null) return "-";
  return `${run.orchestrator} ${run.startedAt} ${run.endState}`;
}

function renderProject(view: ProjectView): string {
  return [
    `${view.name}  ${view.state}`,
    `path:      ${view.path}`,
    `spec:      ${renderSpec(view.spec)}   approved: ${view.spec.approved ? "yes" : "no"}`,
    `lock:      ${renderLock(view.lock)}`,
    `phase:     ${view.phase}`,
    `plan:      ${view.plan}${view.completion === null ? "" : ` (verified ${view.completion.head.slice(0, 12)})`}`,
    `last run:  ${renderRun(view.lastRun)}`,
    "",
  ].join("\n");
}

export async function cmdStatus(args: string[], io: CliIo = defaultIo()): Promise<number> {
  const json = args.includes("--json");
  const dbFile = join(forceHome(), "force.db");

  if (!existsSync(dbFile)) {
    if (json) io.stdout.write("[]\n");
    else io.stdout.write("No projects registered.\n");
    return 0;
  }

  const reg = openRegistryReadOnly(dbFile);
  try {
    const root = gitRoot(io.cwd);
    const project = root === null ? undefined : reg.getProjectByPath(root);

    if (project !== undefined && root !== null) {
      const view = buildView(reg, project, root);
      if (json) {
        io.stdout.write(`${JSON.stringify(view, null, 2)}\n`);
      } else {
        io.stdout.write(renderProject(view));
      }
      return 0;
    }

    const projects = reg.listProjects();
    if (json) {
      io.stdout.write(
        `${JSON.stringify(
          projects.map((p) => ({ name: p.name, state: p.state, path: p.path })),
          null,
          2,
        )}\n`,
      );
      return 0;
    }
    if (projects.length === 0) {
      io.stdout.write("No projects registered.\n");
      return 0;
    }
    for (const p of projects) {
      io.stdout.write(`${p.name}  ${p.state}  ${p.path}\n`);
    }
    return 0;
  } finally {
    reg.close();
  }
}
