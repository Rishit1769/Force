import type { AgentView, ProjectActivity } from "./types.ts";

export type InteractionKind = "delegation" | "acknowledgement" | "implementation" | "result" | "review" |
  "correction" | "retry" | "verification" | "failure" | "blocker" | "commit";

export interface Interaction {
  id: string;
  kind: InteractionKind;
  at: string | null;
  source: string;
  target: string | null;
  task: string | null;
  text: string;
}

export function agentStatus(agent: AgentView): "active" | "completed" | "failed" | "interrupted" | "blocked" {
  if (agent.liveness === "disconnected" || /run ended: interrupted/.test(agent.status) || agent.exitCode === 130) return "interrupted";
  if (agent.state === "blocked") return "blocked";
  if (agent.state === "failed" || (agent.exitCode !== null && agent.exitCode !== 0)) return "failed";
  return agent.liveness === "finished" ? "completed" : "active";
}

/** Inter-agent interactions require a linked launcher action or an observed output.
 * Local tool work is an event on its own node, not a message to another agent. */
export function interactions(project: ProjectActivity): Interaction[] {
  const orchestrator = project.orchestrator;
  if (!orchestrator) return [];
  const events: Interaction[] = [];
  const add = (event: Interaction) => { events.push(event); };
  for (const worker of project.workers) {
    const task = worker.task?.id ?? worker.brief;
    const launches = worker.evidence?.launches ?? [];
    launches.forEach((launch, i) => {
      const at = launch.at ?? (launches.length === 1 ? worker.startedAt : null);
      add({ id: worker.id + ":launch:" + i, kind: launch.status === "failed" && worker.evidence?.resultAt === null ? "failure" : i === 0 ? "delegation" : "retry",
        at, source: orchestrator.id, target: worker.id, task, text: launch.text });
    });
    if (worker.history.length && worker.startedAt) {
      const first = worker.history.find(action => action.at !== null);
      if (first) add({ id: worker.id + ":ack", kind: "acknowledgement", at: first.at, source: worker.id,
        target: null, task, text: "Hermes recorded worker activity: " + first.text });
    }
    if (worker.evidence?.resultAt) {
      const kind = worker.exitCode === 0 ? "result" : "failure";
      add({ id: worker.id + ":exit:" + worker.evidence.resultAt, kind, at: worker.evidence.resultAt,
        source: worker.id, target: orchestrator.id, task, text: "Worker output recorded exit " + worker.exitCode });
    }
  }
  for (const agent of [orchestrator, ...project.workers]) {
    for (const action of agent.history) {
      if (action.launchedBrief) continue;
      const kind: InteractionKind | null = action.status === "failed" ? "failure" :
        action.kind === "reviewing" ? "review" : action.kind === "testing" ? "verification" :
        action.kind === "editing" || action.kind === "implementing" ? "implementation" :
        action.kind === "correcting" ? "correction" : action.kind === "retrying" ? "retry" : null;
      if (kind) add({ id: agent.id + ":" + kind + ":" + action.at + ":" + action.text + ":" + action.status,
        kind, at: action.at, source: agent.id, target: null, task: agent.task?.id ?? agent.brief, text: action.text });
    }
  }
  const inRun = (at: string) => project.run !== null && at >= project.run.startedAt &&
    (project.run.endedAt === null || at <= project.run.endedAt);
  for (const row of project.verifications.filter(row => inRun(row.at))) {
    add({ id: "check:" + row.at + row.command, kind: row.passed ? "verification" : "failure",
      at: row.at, source: "FORCE verification", target: null, task: null,
      text: (row.passed ? "FORCE verification passed: " : "FORCE verification failed: ") + row.command });
  }
  for (const commit of project.commits.filter(commit => inRun(commit.date))) {
    add({ id: "commit:" + commit.hash, kind: "commit", at: commit.date, source: project.name + " Git history",
      target: null, task: null, text: "Project commit " + commit.hash.slice(0, 8) + " · " + commit.subject });
  }
  if (project.run?.endState === "blocked") {
    add({ id: project.run.id + ":blocked", kind: "blocker", at: project.run.endedAt, source: orchestrator.id,
      target: null, task: null, text: project.state === "blocked" ? project.blockReason ?? "Run recorded a blocker" : "Run recorded a blocker" });
  }
  return [...new Map(events.map(event => [event.id, event])).values()]
    .sort((a, b) => (b.at ?? "").localeCompare(a.at ?? "")).slice(0, 120);
}

export interface Relationship { source: string; target: string; reason: string }

export function relationships(project: ProjectActivity, workers: AgentView[]): Relationship[] {
  const result: Relationship[] = [];
  for (const first of workers) {
    for (const second of workers) {
      if (first === second) continue;
      const before = first.phase?.id;
      const after = project.plan?.phases.find(phase => phase.id === second.phase?.id);
      if (before && after?.dependsOn.some(dependency => dependency.toUpperCase() === before.toUpperCase())) {
        result.push({ source: first.id, target: second.id, reason: after.id + " depends on " + before + " in the current plan" });
      }
      if (first.id < second.id) {
        const shared = first.files.filter(file => second.files.includes(file));
        if (shared.length) result.push({ source: first.id, target: second.id, reason: "Shared observed files: " + shared.join(", ") });
      }
    }
  }
  return result.slice(0, 80);
}
