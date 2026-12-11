/**
 * Builds the dashboard's live agent view from existing records (read-only).
 * See src/core/activity.ts for the classification and evidence rules.
 */
import { execFileSync } from "node:child_process";
import { basename, join } from "node:path";

import {
  ACTIVITY_LABEL,
  HermesReader,
  type Action,
  type ActivityKind,
  type Liveness,
  type PlanTaskLite,
  type Stage,
  type Tokens,
  briefObjective,
  linkTask,
  liveness,
  mtimeIso,
  orchestratorTrace,
  promptContainsBrief,
  stagesFor,
} from "../core/activity.ts";
import { tailLines } from "../core/collectors/logs.ts";
import { runOuts } from "../core/collectors/progress.ts";
import { pidAlive } from "../core/lock.ts";
import { readPlan, type ImplementationPlan } from "../core/plan.ts";
import type { Project, Registry, Run } from "../core/registry.ts";
import { readTailInside, readFileInside } from "../core/safefs.ts";
import { readSpec } from "../core/spec.ts";
import { assignment, laneRoot, taskRecords, workerTaskBody, MODEL, PROVIDER } from "../core/workerLanes.ts";
import { liveWorkers, type WorkerProcess } from "../core/workers.ts";

export interface AgentView {
  id: string;
  role: "orchestrator" | "worker";
  name: string;
  model: string | null;
  provider: string | null;
  effort: string | null;
  effortSource: "configured" | "hermes-argument" | "unknown";
  configuredEffort?: string | null;
  projectId: string;
  projectName: string;
  parentId: string | null;
  childIds: string[];
  phase: { id: string; description: string } | null;
  task: { id: string; description: string; state: string; via: string } | null;
  runningTasks: { id: string; description: string }[];
  objective: string | null;
  state: ActivityKind;
  stateLabel: string;
  current: Action | null;
  lastCompleted: Action | null;
  next: string | null;
  files: string[];
  startedAt: string | null;
  lastEventAt: string | null;
  liveness: Liveness;
  status: string;
  tokens: Tokens | null;
  history: Action[];
  stages: Stage[] | null;
  exitCode: number | null;
  report: string | null;
  sessionId: string | null;
  brief: string | null;
  output: string | null;
  evidence?: { launches: Action[]; resultAt: string | null };
  endedAt?: string | null;
  verification: { command: string; passed: boolean; exitCode: number | null; summary: string | null; at: string }[];
}

export interface ProjectActivity {
  id: string;
  name: string;
  path: string;
  state: string;
  blockReason: string | null;
  plan: {
    state: string;
    phases: { id: string; description: string; state: string; dependsOn: string[]; tasks: { id: string; description: string; state: string; commits: number }[] }[];
    currentPhase: { id: string; description: string } | null;
    tasksVerified: number;
    tasksTotal: number;
    requirementsCovered: number;
    requirementsTotal: number;
    blockers: string[];
    ambiguities: string[];
  } | null;
  planIssue: string | null;
  orchestrator: AgentView | null;
  workers: AgentView[];
  commits: { hash: string; date: string; subject: string }[];
  verifications: { command: string; passed: boolean; exitCode: number | null; summary: string | null; at: string }[];
  run: { id: string; orchestrator: string; startedAt: string; endedAt: string | null; endState: string | null; promptKind: string; prevRunId: string | null } | null;
}

export interface ActivityOptions {
  forceHome: string;
  hermesHome: string;
  redact: (text: string) => string;
  nowMs?: number;
  run?: Run;
  /** Seams for tests. */
  liveWorkers?: (home: string, id: string, repo: string) => WorkerProcess[];
  pidAlive?: (pid: number) => boolean;
}

function gitCommits(repo: string, sinceIso: string | null): { hash: string; date: string; subject: string; files: string[] }[] {
  try {
    const args = ["-C", repo, "-c", "core.fsmonitor=false", "log", "-n", "40", "--name-only", "--format=%x1e%H%x09%cI%x09%s"];
    if (sinceIso !== null) args.push(`--since=${sinceIso}`);
    const out = execFileSync("git", args, { encoding: "utf8", timeout: 5000, stdio: ["ignore", "pipe", "ignore"] });
    return out.split("\x1e").filter((chunk) => chunk.trim() !== "").map((chunk) => {
      const [head, ...rest] = chunk.split("\n");
      const [hash, date, subject] = head.split("\t");
      return { hash, date, subject: subject ?? "", files: rest.map((f) => f.trim()).filter(Boolean) };
    });
  } catch {
    return [];
  }
}

function planTasks(plan: ImplementationPlan): PlanTaskLite[] {
  return plan.phases.flatMap((phase) => phase.tasks.map((task) => ({
    id: task.id,
    description: task.description,
    state: task.state,
    components: task.components ?? [],
    commits: task.commits ?? [],
    evidence: task.evidence ?? [],
    phaseId: phase.id,
  })));
}

function lastOf<T>(list: T[], pick: (item: T) => boolean): T | null {
  for (let i = list.length - 1; i >= 0; i--) if (pick(list[i])) return list[i];
  return null;
}

function redactAction(action: Action, redact: (text: string) => string): Action {
  return { ...action, text: redact(action.text), files: action.files.map(redact) };
}

/** Builds live activity for the given projects. Read-only throughout. */
export function buildActivity(reg: Registry, projects: Project[], options: ActivityOptions): ProjectActivity[] {
  const nowMs = options.nowMs ?? Date.now();
  const alive = options.pidAlive ?? pidAlive;
  const findLive = options.liveWorkers ?? liveWorkers;
  const hermes = new HermesReader(options.hermesHome);
  try {
    return projects.map((project) => buildProject(reg, project, options, hermes, nowMs, alive, findLive));
  } finally {
    hermes.close();
  }
}

function runWorkerEffort(home: string, runId: string): string | null {
  const dir = join("runs", runId);
  try {
    const raw = readFileInside(home, join(dir, "runtime.json"), 4096);
    const config = raw === null ? null : JSON.parse(raw);
    if (typeof config?.workerEffort === "string") return config.workerEffort;
    if (config?.laneProtocol !== "domain-v1") return null;

    // Older runs copied their worker and its settings into the run directory.
    // Runs started by a checkout copy .ts files, runs from the package copy .js.
    const either = (path: string) => readFileInside(home, join(dir, path + ".ts"), 32 * 1024)
      ?? readFileInside(home, join(dir, path + ".js"), 32 * 1024);
    const worker = either("plan-tools/runtime/worker");
    const literal = worker?.match(/"--reasoning", "([a-z]+)"/);
    if (literal) return literal[1];
    if (worker?.includes('"--reasoning", REASONING')) {
      const lanes = either("plan-tools/src/core/workerLanes");
      return lanes?.match(/^export const REASONING = "([a-z]+)";$/m)?.[1] ?? null;
    }
  } catch { /* Launch metadata is unavailable. */ }
  return null;
}

function buildProject(
  reg: Registry,
  project: Project,
  options: ActivityOptions,
  hermes: HermesReader,
  nowMs: number,
  alive: (pid: number) => boolean,
  findLive: (home: string, id: string, repo: string) => WorkerProcess[],
): ProjectActivity {
  const redact = options.redact;
  const run = options.run ?? reg.latestRun(project.id);

  // ---- plan
  let spec = null;
  try { spec = readSpec(project.path); } catch { spec = null; }
  let plan: ImplementationPlan | null = null;
  let planIssue: string | null = null;
  if (spec === null) planIssue = "dream_build.md not readable";
  else {
    const stored = readPlan(options.forceHome, project.id, spec);
    if (stored.state === "valid") plan = stored.plan;
    else planIssue = stored.state === "missing" ? "no implementation plan yet" : `plan invalid: ${stored.reason}`;
  }
  const tasks = plan === null ? [] : planTasks(plan);
  const runningTasks = tasks.filter((task) => task.state === "running");
  const currentPhase = plan === null ? null
    : plan.phases.find((phase) => phase.state === "running") ?? plan.phases.find((phase) => phase.state !== "verified") ?? null;
  let planView: ProjectActivity["plan"] = null;
  if (plan !== null) {
    const verifiedReqs = new Set(tasks.filter((task) => task.state === "verified").flatMap((task) =>
      (plan as ImplementationPlan).phases.flatMap((phase) => phase.tasks).find((t) => t.id === task.id)?.requirementIds ?? []));
    planView = {
      state: plan.state,
      phases: plan.phases.map((phase) => ({
        id: phase.id, description: phase.description, state: phase.state, dependsOn: phase.dependsOn,
        tasks: phase.tasks.map((task) => ({ id: task.id, description: task.description, state: task.state, commits: task.commits.length })),
      })),
      currentPhase: currentPhase === null ? null : { id: currentPhase.id, description: currentPhase.description },
      tasksVerified: tasks.filter((task) => task.state === "verified").length,
      tasksTotal: tasks.length,
      requirementsCovered: plan.requirements.filter((req) => verifiedReqs.has(req.id)).length,
      requirementsTotal: plan.requirements.length,
      blockers: plan.blockers.map(redact),
      ambiguities: plan.ambiguities.map(redact),
    };
  }

  // ---- verifications and commits
  const verifications = (reg.prepare(
    `SELECT command, passed, exit_code AS exitCode, summary, at FROM verifications
     WHERE project_id = ? ORDER BY at DESC, id DESC LIMIT 12`,
  ).all(project.id) as { command: string; passed: number; exitCode: number | null; summary: string | null; at: string }[])
    .map((row) => ({ command: redact(row.command), passed: row.passed === 1, exitCode: row.exitCode, summary: row.summary === null ? null : redact(row.summary), at: row.at }));
  const recent = gitCommits(project.path, null).slice(0, 10);
  const runCommits = run === undefined ? [] : gitCommits(project.path, run.startedAt)
    .filter(commit => run.endedAt === null || Date.parse(commit.date) <= Date.parse(run.endedAt) + 1000);

  if (run === undefined) {
    return {
      id: project.id, name: project.name, path: project.path, state: project.state, blockReason: project.blockReason,
      plan: planView, planIssue, orchestrator: null, workers: [],
      commits: recent.map(({ hash, date, subject }) => ({ hash, date, subject: redact(subject) })),
      verifications, run: null,
    };
  }

  // ---- orchestrator trace
  const lines = tailLines(run.eventsPath, 2 * 1024 * 1024);
  const trace = orchestratorTrace(lines, project.path);
  const eventsAt = mtimeIso(run.eventsPath);
  const runEnded = run.endedAt !== null;
  const orchAlive = run.pid === null ? null : alive(run.pid);

  // ---- workers: live records for this run + briefs launched in this run's events
  const live = findLive(options.forceHome, project.id, project.path).filter((worker) => worker.runId === run.id);
  const configuredEffort = runWorkerEffort(options.forceHome, run.id);
  const attempts = /^[a-f0-9]{12}$/.test(project.id)
    ? taskRecords(laneRoot(options.forceHome, project.id)).filter(attempt => attempt.run === run.id) : [];
  const launched = trace.actions.filter((action) => action.launchedBrief !== undefined);
  const briefNames: string[] = [];
  for (const action of launched) if (!briefNames.includes(action.launchedBrief as string)) briefNames.push(action.launchedBrief as string);
  for (const worker of live) { const name = basename(worker.brief); if (!briefNames.includes(name)) briefNames.push(name); }
  const outsSrc = runOuts(project.path);
  const inRun = (at: string): boolean => Date.parse(at) >= Date.parse(run.startedAt) &&
    (run.endedAt === null || Date.parse(at) <= Date.parse(run.endedAt) + 1000);
  const outs = outsSrc.available ? outsSrc.data.filter(out => inRun(out.mtime)) : [];
  const sessions = hermes.sessionsIn(project.path, run.startedAt).filter(session => session.startedAt !== null && inRun(session.startedAt));
  const turns = hermes.workerTurns(project.path, run.startedAt);
  const claimed = new Set<string>();
  const orchestratorId = `orch:${run.id}`;

  const workers: AgentView[] = briefNames.map((briefName) => {
    const stem = briefName.replace(/\.md$/, "");
    let briefText: string | null = null;
    try { briefText = readFileInside(project.path, "docs/review/briefs/" + briefName, 64 * 1024); } catch { /* Unreadable or unsafe path. */ }
    const output = outs.find((o) => o.name.replace(/\.(out|log|txt)$/, "") === stem) ?? null;
    const record = live.find((worker) => basename(worker.brief) === briefName) ?? null;
    const launches = launched.filter(action => action.launchedBrief === briefName);
    const launch = launches.at(-1);
    const attempt = attempts.find(row => row.brief !== undefined && basename(row.brief) === briefName &&
      (record === null || row.started === record.startedAt));
    const hermesEffort = record?.hermesEffort ?? attempt?.hermesEffort ?? null;
    const launchStart = record?.startedAt ?? launch?.at ?? run.startedAt;
    const out = output !== null && Date.parse(output.mtime) >= Date.parse(launchStart) ? output : null;
    let assigned: ReturnType<typeof assignment> | null = null;
    if (briefText !== null) {
      try { assigned = assignment(briefText); } catch { /* Legacy briefs lack routing headers. */ }
    }
    const body = assigned !== null && briefText !== null ? workerTaskBody(briefText) : "";
    const matches = body === "" ? [] : turns.filter(candidate =>
      Date.parse(candidate.at) >= Date.parse(launchStart) &&
      (out?.exit == null || Date.parse(candidate.at) <= Date.parse(out.mtime)) &&
      (out?.sessionId == null || candidate.session.id === out.sessionId) &&
      (candidate.prompt.trimEnd().endsWith("\n## Task\n" + body) ||
       candidate.prompt.trimEnd() === "## Next task · same domain and scope rules\n" + body));
    const turn = matches.length === 1 ? matches[0] : null;
    let session = turn?.session ?? null;
    if (assigned === null) {
      session = out?.sessionId != null && !claimed.has(out.sessionId) ? sessions.find(s => s.id === out.sessionId) ?? null : null;
      if (session === null && briefText !== null) {
        session = sessions.find(s => !claimed.has(s.id) && promptContainsBrief(s.firstPrompt, briefText)) ?? null;
      }
      if (session !== null) claimed.add(session.id);
    }
    const wtrace = session === null ? { actions: [], next: null, report: null, lastAt: null } :
      hermes.trace(session.id, project.path, 120, turn?.at, out?.exit != null ? out.mtime : undefined);
    const edited = [...new Set(wtrace.actions.filter((a) => a.kind === "editing").flatMap((a) => a.files))];
    const assignedTask = assigned === null ? undefined : tasks.find(task => task.id.toUpperCase() === assigned.task);
    const link = assigned !== null ? (assignedTask === undefined ? null : { task: assignedTask, via: "FORCE task assignment in worker brief" }) :
      linkTask(tasks, session?.id ?? out?.sessionId ?? null, edited);
    const launchIndex = launch === undefined ? -1 : trace.actions.indexOf(launch);
    const afterLaunch = launchIndex < 0 ? [] : trace.actions.slice(launchIndex + 1);
    const workerStart = record?.startedAt ?? turn?.at ?? session?.startedAt ?? launch?.at ?? null;
    const commitsTouching = edited.length === 0 ? [] : runCommits
      .filter((c) => workerStart === null || Date.parse(c.date) >= Date.parse(workerStart) - 1000)
      .filter((c) => c.files.some((f) => edited.includes(f))).map((c) => c.hash);
    const finished = out !== null && out.exit !== null;
    // Hermes can retain a prior turn's end timestamp while a reused session is live.
    const sessionFinished = record === null && session?.endedAt != null &&
      (turn === null || Date.parse(session.endedAt) >= Date.parse(turn.at));
    const lastEventAt = finished ? out!.mtime : wtrace.lastAt ?? (sessionFinished ? session?.endedAt ?? null : null);
    const live_ = liveness({ processAlive: record !== null ? true : (finished || sessionFinished ? null : false), finished: finished || sessionFinished, lastEventMs: lastEventAt === null ? null : Date.parse(lastEventAt), startedMs: Date.parse(workerStart ?? ""), nowMs });
    const latest = wtrace.actions.at(-1) ?? null;
    let state: ActivityKind;
    // A worker's own EXIT=0 is a claim; only a verified plan task is "completed".
    if (finished) state = out?.exit !== 0 ? "failed" : link?.task.state === "verified" ? "completed" : "awaiting_verification";
    else if (sessionFinished) state = "awaiting_verification";
    else if (live_ === "disconnected") state = "idle";
    else if (latest !== null) state = latest.kind === "unknown" ? "implementing" : latest.kind;
    else state = "implementing";
    const status = finished
      ? `worker exited ${out?.exit}${out?.exit !== 0 ? "" : link?.task.state === "verified" ? " · task verified" : " · awaiting orchestrator verification"}`
      : sessionFinished ? "Hermes session ended; no launcher exit recorded" : live_ === "disconnected" ? "no live process and no EXIT marker (interrupted)" : `running (${live_})`;
    let report = wtrace.report;
    if (report === null && finished) {
      try { report = readTailInside(project.path, "docs/review/runs/" + out!.name, 4096); } catch { /* Output disappeared or changed. */ }
    }
    const stages = stagesFor({
      briefExists: briefText !== null,
      workerActions: wtrace.actions,
      afterLaunch,
      workerExit: out?.exit ?? null,
      briefName,
      commitsTouchingFiles: commitsTouching,
      task: link?.task ?? null,
    });
    return {
      id: `worker:${run.id}:${stem}`,
      role: "worker",
      name: `DeepSeek worker · ${stem}`,
      model: session?.model ?? MODEL,
      provider: session?.provider ?? PROVIDER,
      effort: hermesEffort ?? configuredEffort,
      effortSource: hermesEffort !== null ? "hermes-argument" : configuredEffort !== null ? "configured" : "unknown",
      configuredEffort,
      projectId: project.id,
      projectName: project.name,
      parentId: orchestratorId,
      childIds: [],
      phase: link === null ? null : (() => { const phase = plan?.phases.find((p) => p.id === link.task.phaseId); return phase === undefined ? null : { id: phase.id, description: phase.description }; })(),
      task: link === null ? null : { id: link.task.id, description: redact(link.task.description), state: link.task.state, via: link.via },
      runningTasks: [],
      objective: briefText === null ? null : redact(briefObjective(briefText) ?? ""),
      state,
      stateLabel: ACTIVITY_LABEL[state],
      current: finished || live_ === "disconnected" || latest === null ? null : redactAction(latest, redact),
      lastCompleted: (() => { const done = lastOf(wtrace.actions, (a) => a.status === "ok"); return done === null ? null : redactAction(done, redact); })(),
      next: wtrace.next === null ? null : redact(wtrace.next),
      files: edited.length > 0 ? edited.slice(-12).map(redact) : [...new Set(wtrace.actions.flatMap((a) => a.files))].slice(-8).map(redact),
      startedAt: workerStart,
      lastEventAt,
      liveness: live_,
      status,
      tokens: session?.tokens ?? null,
      history: wtrace.actions.slice(-40).map((a) => redactAction(a, redact)),
      stages,
      exitCode: out?.exit ?? null,
      report: report === null ? null : redact(report),
      sessionId: session?.id ?? out?.sessionId ?? null,
      brief: `docs/review/briefs/${briefName}`,
      output: out === null ? null : `docs/review/runs/${out.name}`,
      endedAt: finished ? out!.mtime : (sessionFinished ? session?.endedAt ?? null : null) ?? (runEnded ? run.endedAt : null),
      evidence: { launches: launched.filter(a => a.launchedBrief === briefName).map(a => redactAction(a, redact)), resultAt: finished ? out!.mtime : null },
      verification: [],
    };
  });

  // ---- orchestrator card
  const actions = trace.actions;
  const runningAction = lastOf(actions, (a) => a.status === "running");
  const lastDone = lastOf(actions, (a) => a.status === "ok" || a.status === "failed" || a.kind === "message");
  const liveChildren = workers.filter((w) => w.liveness !== "finished" && w.liveness !== "disconnected").length;
  const orchLive = liveness({ processAlive: runEnded ? null : orchAlive, finished: runEnded, lastEventMs: eventsAt === null ? null : Date.parse(eventsAt), nowMs, startedMs: Date.parse(run.startedAt), waitingOnChildren: liveChildren > 0 });
  let state: ActivityKind;
  if (runEnded) state = run.endState === "completed" ? "completed" : run.endState === "blocked" ? "blocked" : "idle";
  else if (orchLive === "disconnected") state = "idle";
  // Codex runs a launched worker in the foreground: while that worker is alive the
  // orchestrator is waiting on it, not implementing itself.
  else if (runningAction?.launchedBrief !== undefined && workers.some((w) => w.brief?.endsWith(`/${runningAction.launchedBrief}`) && w.liveness !== "finished" && w.liveness !== "disconnected")) state = "waiting_worker";
  else if (runningAction !== null && runningAction.kind !== "unknown") state = runningAction.kind;
  else if (liveChildren > 0) state = "waiting_worker";
  else if (actions.length === 0 && run.promptKind === "resume") state = "retrying";
  else if (lastDone !== null && lastDone.kind !== "message" && lastDone.kind !== "unknown") state = lastDone.kind;
  else state = actions.length === 0 ? "planning" : "unknown";
  const orchFiles = [...new Set(actions.slice(-20).flatMap((a) => a.files))].slice(-10);
  const orchStatus = runEnded
    ? `run ended: ${run.endState ?? "unknown"}${run.exitCode === null ? "" : ` (exit ${run.exitCode})`}`
    : orchLive === "disconnected" ? "orchestrator process is gone but the run was not closed (interrupted)" : `running (${orchLive})`;
  const orchestrator: AgentView = {
    id: orchestratorId,
    role: "orchestrator",
    name: `${run.orchestrator === "claude" ? "Claude Code" : "Codex"} orchestrator`,
    model: run.model,
    provider: run.orchestrator === "claude" ? "anthropic" : "openai",
    effort: run.effort,
    effortSource: "configured",
    projectId: project.id,
    projectName: project.name,
    parentId: null,
    childIds: workers.map((w) => w.id),
    phase: currentPhase === null ? null : { id: currentPhase.id, description: redact(currentPhase.description) },
    task: null,
    runningTasks: runningTasks.map((task) => ({ id: task.id, description: redact(task.description) })),
    objective: currentPhase === null ? null : redact(`Phase ${currentPhase.id}: ${currentPhase.description}`),
    state,
    stateLabel: ACTIVITY_LABEL[state],
    // A disconnected or ended agent has no "current" action, only its latest observed one.
    current: runningAction === null || orchLive === "disconnected" || orchLive === "finished" ? null : redactAction(runningAction, redact),
    lastCompleted: lastDone === null ? null : redactAction(lastDone, redact),
    next: trace.next === null ? null : redact(trace.next),
    files: orchFiles.map(redact),
    startedAt: run.startedAt,
    lastEventAt: eventsAt,
    liveness: orchLive,
    status: orchStatus,
    tokens: trace.tokens,
    history: actions.slice(-60).map((a) => redactAction(a, redact)),
    stages: null,
    exitCode: run.exitCode,
    report: null,
    sessionId: run.sessionId,
    brief: null,
    output: null,
    endedAt: run.endedAt,
    verification: verifications.slice(0, 6),
  };

  return {
    id: project.id, name: project.name, path: project.path, state: project.state, blockReason: project.blockReason === null ? null : redact(project.blockReason),
    plan: planView, planIssue, orchestrator, workers,
    commits: recent.map(({ hash, date, subject }) => ({ hash, date, subject: redact(subject) })),
    verifications,
    run: { id: run.id, orchestrator: run.orchestrator, startedAt: run.startedAt, endedAt: run.endedAt, endState: run.endState, promptKind: run.promptKind, prevRunId: run.prevRunId },
  };
}
