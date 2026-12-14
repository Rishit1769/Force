import {
  execFile,
  execFileSync,
  spawn as spawnProcess,
  type ChildProcess,
  type SpawnOptions,
} from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import {
  appendFileSync,
  chmodSync,
  copyFileSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

import { acquireLock, pidAlive, releaseLock } from "../core/lock.ts";
import { PLAN_FILE, planDirectory, readPlan } from "../core/plan.ts";
import { committedHead, verifyHost, verifyCommits } from "../core/verification.ts";
import { forceHome, projectId } from "../core/paths.ts";
import { SOURCE_EXT } from "../core/ext.ts";
import { ConfigError, executionMode, loadConfig, type ExecutionMode, type ForceConfig } from "../core/config.ts";
import { filterEnv, secretValues } from "../core/env.ts";
import { resolveWorkflow, WorkflowError, type Workflow } from "../core/workflow.ts";
import { recoverWorkerLocks, WORKER_LOCK_BLOCKED_EXIT } from "../core/workerLock.ts";
import { prepareWorkerProtocol, WORKER_PROTOCOL, WORKER_PROTOCOL_EXIT } from "../core/workerProtocol.ts";
import { laneRoot, workerBlock, workerReasoning } from "../core/workerLanes.ts";
import { stopRunWorkers } from "../core/workers.ts";
import { renderPrompt } from "../core/prompts.ts";
import { reconcile, renderRecovery, type RecoveryReport } from "../core/reconcile.ts";
import { buildRedactor } from "../core/redact.ts";
import {
  ALLOWED_TRANSITIONS,
  openRegistry,
  type Orchestrator,
  type ProjectState,
  type PromptKind,
  type Registry,
} from "../core/registry.ts";
import { readFileInside, resolveInside, writeFileInside } from "../core/safefs.ts";
import { readSpec } from "../core/spec.ts";
import { installWorkerLauncher, refreshProjectRunner } from "../core/runtime/workerLauncher.ts";
import { describeEvent } from "./progress.ts";
import { cmdAgentsMd, cmdClaudeMd } from "./manageddocs.ts";
import { resolveRepo } from "./common.ts";
import { defaultIo, type CliIo } from "./init.ts";

const GUARDIAN_MS = 10_000;
const KILL_GRACE_MS = 10_000;
const VERIFY_TIMEOUT_MS = 30 * 60 * 1000;
const USAGE_TIMEOUT_MS = 20_000;
const RUN_OPTIONS = ["--checked", "--unattended", "--container", "--fresh", "--yes"];

const MODELS: Record<Orchestrator, string> = {
  claude: "claude-opus-5-5",
  codex: "gpt-6.2-sol",
};

/** Injectable seams; production defaults wire the real modules. */
export interface LaunchDeps {
  runCheck: (options: Parameters<typeof verifyHost>[0]) => { status: number | null; output?: string } | Promise<{ status: number | null; output?: string }>;
  /** Raw `hermes usage ... --json` payload; throwing means "unreadable". */
  usage: (bin: string) => unknown;
  which: (bin: string) => string | null;
  reconcile: (args: Parameters<typeof reconcile>[0]) => RecoveryReport;
  guardianIntervalMs: number;
  killGraceMs: number;
}

export interface LaunchIo extends CliIo {
  spawn: (command: string, args: string[], options: SpawnOptions) => ChildProcess;
  now: () => number;
  deps?: Partial<LaunchDeps>;
}

export function defaultLaunchDeps(): LaunchDeps {
  return {
    runCheck: verifyHost,
    usage: (bin) =>
      JSON.parse(
        execFileSync(bin, ["usage", "--provider", "opencode-go", "--json"], {
          encoding: "utf8",
          timeout: USAGE_TIMEOUT_MS,
          stdio: ["ignore", "pipe", "pipe"],
        }),
      ) as unknown,
    which: (bin) => {
      try {
        const paths = execFileSync("which", [bin], {
          encoding: "utf8",
          stdio: ["ignore", "pipe", "ignore"],
        }).trim().split("\n").filter(Boolean);
        return paths[0] ?? null;
      } catch {
        return null;
      }
    },
    reconcile: (args) => reconcile(args),
    guardianIntervalMs: GUARDIAN_MS,
    killGraceMs: KILL_GRACE_MS,
  };
}

export function defaultLaunchIo(): LaunchIo {
  return {
    ...defaultIo(),
    spawn: (command, args, options) => spawnProcess(command, args, options),
    now: () => Date.now(),
    deps: defaultLaunchDeps(),
  };
}

function resolveDeps(overrides: Partial<LaunchDeps> | undefined): LaunchDeps {
  return { ...defaultLaunchDeps(), ...overrides };
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function shortestStatePath(from: ProjectState, to: ProjectState): ProjectState[] | null {
  if (from === to) return [];
  const seen = new Set<ProjectState>([from]);
  const queue: ProjectState[][] = [[from]];
  while (queue.length > 0) {
    const path = queue.shift() as ProjectState[];
    const current = path[path.length - 1];
    for (const next of ALLOWED_TRANSITIONS[current] ?? []) {
      if (seen.has(next)) continue;
      const candidate = [...path, next];
      if (next === to) return candidate.slice(1);
      seen.add(next);
      queue.push(candidate);
    }
  }
  return null;
}

/**
 * Move to `to` through legal intermediate states (the registry state machine
 * refuses `ready -> blocked` directly, for example). Silent when already there.
 */
function setStateVia(
  reg: Registry,
  id: string,
  to: ProjectState,
  reason: string | null = null,
): void {
  const project = reg.getProject(id);
  if (project === undefined) return;
  const path = shortestStatePath(project.state, to);
  if (path === null) {
    reg.setState(id, to, reason);
    return;
  }
  for (const step of path) {
    reg.setState(id, step, step === to ? reason : null);
  }
}

function makeRunId(now: number): string {
  const d = new Date(now);
  const pad = (value: number): string => String(value).padStart(2, "0");
  const stamp =
    `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}` +
    `${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
  return `r-${stamp}-${randomBytes(3).toString("hex")}`;
}

interface QuotaWindow {
  name: string;
  usedPercent: number;
}

/** Best-effort extraction of `windows[].used_percent`; null when unreadable. */
function quotaWindows(report: unknown): QuotaWindow[] | null {
  if (typeof report !== "object" || report === null) return null;
  const windows = (report as { windows?: unknown }).windows;
  if (!Array.isArray(windows)) return null;
  const found: QuotaWindow[] = [];
  windows.forEach((entry, index) => {
    if (typeof entry !== "object" || entry === null) return;
    const record = entry as Record<string, unknown>;
    const raw = record.used_percent ?? record.usedPercent ?? record.used_pct;
    const value = typeof raw === "number" ? raw : typeof raw === "string" ? Number(raw) : Number.NaN;
    if (!Number.isFinite(value)) return;
    const label = [record.name, record.window, record.label, record.id].find(
      (candidate): candidate is string => typeof candidate === "string" && candidate !== "",
    );
    found.push({ name: label ?? `window ${index + 1}`, usedPercent: value });
  });
  return found;
}

function toolNameFrom(value: unknown): string | null {
  if (typeof value !== "object" || value === null) return null;
  const record = value as Record<string, unknown>;
  for (const key of ["tool_name", "toolName", "name", "tool"]) {
    const candidate = record[key];
    if (typeof candidate === "string" && candidate !== "") return candidate;
  }
  return null;
}

function firstToolUseName(event: Record<string, unknown>): string | null {
  const msg = event.message;
  if (typeof msg !== "object" || msg === null) return null;
  const content = (msg as { content?: unknown }).content;
  if (!Array.isArray(content)) return null;
  for (const block of content) {
    if (typeof block !== "object" || block === null) continue;
    const record = block as Record<string, unknown>;
    if (record.type === "tool_use" && typeof record.name === "string") return record.name;
  }
  return null;
}

function clip(value: string, max: number): string {
  return value.length <= max ? value : `${value.slice(0, max - 1)}…`;
}

/**
 * `force claude` / `force codex`: approved specification, project lock,
 * global host workers, persistent plans and independent verification.
 */
export async function cmdLaunch(orch: Orchestrator, args: string[], io: LaunchIo): Promise<number> {
  const unknown = args.find((arg) => !RUN_OPTIONS.includes(arg));
  if (unknown !== undefined) {
    io.stderr.write(`Unknown option: ${unknown}. Options: ${RUN_OPTIONS.join(" ")}. Run 'force modes' for execution modes.\n`);
    return 2;
  }
  const maxCorrectionRuns = 2;
  let nextArgs = args;
  for (let attempt = 0; attempt <= maxCorrectionRuns; attempt++) {
    const result = await launchOnce(orch, nextArgs, io);
    if (typeof result === "number") return result;
    if (result === "restart_session") {
      nextArgs = [...args.filter((arg) => arg !== "--fresh"), "--fresh"];
      io.stdout.write("Previous session is unavailable. Recovering from the plan in a fresh session.\n");
    } else {
      nextArgs = args.filter((arg) => arg !== "--fresh");
      if (attempt < maxCorrectionRuns) io.stdout.write("Recoverable error or incomplete work. Resuming from saved progress (retry " + (attempt + 1) + "/" + maxCorrectionRuns + ").\n");
    }
  }
  return 1;
}

async function launchOnce(
  orch: Orchestrator,
  args: string[],
  io: LaunchIo,
): Promise<number | "repair_verification" | "restart_session" | "continue_work"> {
  const fresh = args.includes("--fresh");
  const assumeYes = args.includes("--yes");
  const deps = resolveDeps(io.deps);
  const say = (line: string): void => {
    io.stdout.write(`${line}\n`);
  };
  const warn = (line: string): void => {
    io.stderr.write(`${line}\n`);
  };

  const repo = resolveRepo(io);
  if (repo === null) {
    warn("Not a git repository.");
    return 2;
  }

  let config: ForceConfig;
  let mode: ExecutionMode;
  let workflow: Workflow;
  try {
    config = loadConfig(io.env);
    mode = executionMode(args, io.env, config);
    workflow = resolveWorkflow(io.env);
  } catch (error) {
    if (!(error instanceof ConfigError || error instanceof WorkflowError)) throw error;
    warn(error.message);
    return 3;
  }
  if (mode === "container") {
    warn("Container runs are started by 'force " + orch + " --container' on the host.");
    return 3;
  }
  // Workers decide their own approvals, so they only run in unattended mode.
  const delegation = mode === "unattended" && io.env.FORCE_NO_WORKERS !== "1";

  const reg = openRegistry();
  let runId = "";
  let locked = false;
  let lockProject: string | null = null;

  const startup = new AbortController();
  const cancelStartup = () => startup.abort();
  process.on("SIGINT", cancelStartup);
  process.on("SIGTERM", cancelStartup);
  try {
    // ---- 1. registration -------------------------------------------------
    const registered = reg.getProjectByPath(repo) ?? reg.getProject(projectId(repo));
    if (registered === undefined) {
      warn(io.env.FORCE_CONTAINER === "1"
        ? "Run force init --container first. Container runs keep their own approval and state."
        : "Run force init first.");
      return 3;
    }
    const id = registered.id;
    lockProject = id;
    if (mode === "checked" && orch === "codex") {
      warn("Checked mode is not supported for Codex: its workspace sandbox blocks Git commits, which FORCE requires.\n" +
        "Use 'force claude', or opt in with 'force codex --unattended' or 'force codex --container'.\n" +
        "Run 'force modes' to compare them.");
      return 3;
    }

    // ---- 6. lock ---------------------------------------------------------
    runId = makeRunId(io.now());
    const acquired = acquireLock(reg, id, runId, orch);
    if (!acquired.ok) {
      const holder = acquired.holder;
      warn(`${repo} is locked by ${holder.orchestrator} pid ${holder.pid} since ${holder.acquiredAt}.`);
      return 3;
    }
    locked = true;
    if (acquired.stale === true) {
      say(`Stale lock from pid ${acquired.holder.pid} cleared.`);
    }

    const project = reg.getProject(id) ?? registered;

    // ---- 3. spec + approval ---------------------------------------------
    const spec = readSpec(repo);
    if (spec === null) {
      warn("No dream_build.md.");
      return 3;
    }
    if (project.specHash !== null && project.specHash !== spec.hash) {
      setStateVia(reg, id, "awaiting_approval", "spec changed since approval");
      warn(
        `dream_build.md changed since approval (hash ${project.specHash.slice(0, 8)} → ` +
          `${spec.hash.slice(0, 8)}). Re-approve with force init.`,
      );
      return 3;
    }
    if (spec.approvalIssue !== null) {
      warn(spec.approvalIssue);
      return 3;
    }
    if (!spec.statusApproved || reg.getApproval(id, spec.hash) === undefined) {
      warn("dream_build.md is not approved. Set Status to APPROVED and run force init in a terminal.");
      return 3;
    }

    const home = forceHome();
    try { prepareWorkerProtocol(home, id, laneRoot(home, id)); }
    catch (error) {
      const reason = message(error);
      setStateVia(reg, id, "blocked", reason);
      warn(reason);
      return WORKER_PROTOCOL_EXIT;
    }
    const storedPlan = readPlan(home, id, spec);
    if (project.state === "completed") {
      const receipt = reg.getCompletion(id, spec.hash);
      if (receipt !== null && storedPlan.state === "valid" && receipt.planHash === storedPlan.hash &&
          committedHead(repo) === receipt.head) {
        say("Project is completed. Nothing to do.");
        return 0;
      }
      setStateVia(reg, id, "ready", "No current completion receipt");
    }

    // ---- 4. binaries -----------------------------------------------------
    const binaries = new Map<string, string>();
    for (const bin of delegation ? [orch, "hermes"] : [orch]) {
      const found = deps.which(bin);
      if (found === null) {
        warn(bin + " not found on PATH.");
        return 3;
      }
      binaries.set(bin, found);
    }

    // ---- 5. quota (best effort) -----------------------------------------
    if (delegation && !assumeYes) {
      let report: unknown = null;
      let readable = true;
      try {
        report = deps.usage("hermes");
      } catch {
        readable = false;
      }
      const windows = readable ? quotaWindows(report) : null;
      if (windows === null) {
        warn("Quota check failed; continuing without the OpenCode Go usage window.");
      } else {
        const hot = windows.find((window) => window.usedPercent >= 95);
        if (hot !== undefined) {
          warn(
            `OpenCode Go quota window ${hot.name} is ${hot.usedPercent}% used (>= 95%). ` +
              "Re-run with --yes to continue.",
          );
          return 3;
        }
      }
    }

    // ---- 7. reconcile ----------------------------------------------------
    const startMs = io.now();
    const prevRun = reg.latestRun(id);
    if (prevRun?.pid != null && prevRun.endedAt === null && pidAlive(prevRun.pid)) {
      warn(`Previous orchestrator pid ${prevRun.pid} is still running. Wait or stop it first.`);
      return 3;
    }
    let report: RecoveryReport | null = null;
    if (prevRun !== undefined || ["interrupted", "failed", "blocked"].includes(project.state)) {
      report = deps.reconcile({
        repo,
        projectId: id,
        reg,
        hermesHome: io.env.HERMES_HOME || join(homedir(), ".hermes"),
      });
      if (report.activeWorkers.length > 0) {
        warn(`Workers still running for ${repo}: ${report.activeWorkers.length}. Wait or stop them first.`);
        return 3;
      }
      reg.addRecovery({ projectId: id, reportJson: JSON.stringify(report) });
    }

    const relativePlanDir = join("plans", id, spec.hash);
    const planDir = planDirectory(id, spec.hash, home);
    const installDir = fileURLToPath(new URL("../../", import.meta.url));
    const projectHome = io.env.HERMES_HOME || join(homedir(), ".hermes");
    mkdirSync(resolveInside(home, relativePlanDir), { recursive: true, mode: 0o700 });
    mkdirSync(resolveInside(home, join("worker-state", id)), { recursive: true, mode: 0o700 });
    const backup = refreshProjectRunner(repo, home, id, reg);
    if (backup !== null) say("Updated the FORCE-managed worker runner. Backup at " + backup);
    const managedFile = orch === "claude" ? "CLAUDE.md" : "AGENTS.md";
    if (readFileInside(repo, managedFile)?.includes("<!-- FORCE:BEGIN")) {
      const result = await (orch === "claude" ? cmdClaudeMd : cmdAgentsMd)([], io);
      if (result !== 0) return result;
    }

    // ---- 9. run directory ------------------------------------------------
    const runDir = join(home, "runs", runId);
    mkdirSync(runDir, { recursive: true, mode: 0o700 });
    chmodSync(runDir, 0o700);
    mkdirSync(join(runDir, "shim"), { recursive: true, mode: 0o700 });
    const eventsPath = join(runDir, "events.jsonl");
    writeFileSync(eventsPath, "");
    // Other-repo read restrictions can include the FORCE source checkout.
    // Give this run a read-only copy of its plan tools outside that checkout.
    const planTools = join(runDir, "plan-tools");
    for (const rel of [
      "runtime/check-plan.ts", "runtime/domain-worker.ts", "src/core/workerLanes.ts", "src/core/workerLock.ts", "src/core/workerProtocol.ts", "src/core/workerUsage.ts", "src/core/redact.ts", "src/core/workers.ts", "src/core/lock.ts", "src/core/paths.ts", "src/core/plan.ts",
      "src/core/safefs.ts", "src/core/spec.ts", "src/core/env.ts", "docs/implementation-plan.md",
    ].map((path) => path.replace(/\.ts$/, SOURCE_EXT))) {
      const target = join(planTools, rel === "runtime/domain-worker" + SOURCE_EXT ? "runtime/worker" + SOURCE_EXT : rel);
      mkdirSync(dirname(target), { recursive: true, mode: 0o700 });
      copyFileSync(join(installDir, rel), target);
    }
    writeFileSync(join(planTools, "package.json"), '{"type":"module"}', { mode: 0o600 });


    const workflowFile = join(runDir, "workflow.md");
    writeFileSync(workflowFile, workflow.text, { mode: 0o400 });
    const mcpNames = Object.keys(config.mcpServers);
    const mcpConfigFile = join(runDir, "mcp.json");
    if (orch === "claude" && mcpNames.length > 0) {
      const servers = Object.fromEntries(Object.entries(config.mcpServers)
        .map(([name, server]) => [name, { type: "stdio", command: server.command, args: server.args }]));
      writeFileSync(mcpConfigFile, JSON.stringify({ mcpServers: servers }, null, 2), { mode: 0o600 });
    }
    const configuredWorkerEffort = workerReasoning(io.env);
    const workerRunner = delegation ? installWorkerLauncher(installDir, join(planTools, "worker"), {
      HERMES_HOME: projectHome, FORCE_RUN_ID: runId, FORCE_RUN_DIR: runDir, FORCE_LAUNCH_PID: String(process.pid),
      FORCE_REPO: repo, FORCE_HOME_DIR: home, FORCE_PROJECT_ID: id, FORCE_SPEC_HASH: spec.hash,
      FORCE_NODE: process.execPath, FORCE_PLAN_VALIDATOR: join(planTools, "runtime", "check-plan" + SOURCE_EXT),
      FORCE_WORKER_EXECUTOR: join(planTools, "runtime", "worker" + SOURCE_EXT),
      FORCE_HERMES_BIN: binaries.get("hermes")!,
      FORCE_CLIENT_PATH: io.env.PATH ?? "",
      FORCE_ENV_FORWARD: config.forward.join(","), FORCE_WORKER_WEB_TOOLS: config.webTools ? "1" : "0",
      DS_REASONING: configuredWorkerEffort, FORCE_WORKER_PROTOCOL: WORKER_PROTOCOL,
    }) : "";
    writeFileInside(runDir, "runtime.json", JSON.stringify({ projectId: id, runId,
      execution: "local host", mode, delegation, hermesHome: projectHome, worker: binaries.get("hermes") ?? null,
      laneProtocol: WORKER_PROTOCOL, isolation: false, workerEffort: configuredWorkerEffort,
      webTools: delegation && config.webTools, forwardedEnv: config.forward, mcpServers: mcpNames,
      workflow: { source: workflow.source, path: workflow.path, sha256: workflow.sha256 } }, null, 2), 0o600);
    if (startup.signal.aborted) return 130;
    if (readSpec(repo)?.hash !== spec.hash) {
      setStateVia(reg, id, "awaiting_approval", "Approved specification changed before launch");
      warn("dream_build.md changed before launch. Re-approve with force init.");
      return 3;
    }
    say(`Workflow: ${workflow.path} (${workflow.source}).`);
    if (!delegation && config.webTools) {
      say("Note: workers.webTools has no effect because this run has no workers.");
    }
    if (delegation) {
      say("Execution: UNATTENDED on this host. Permission checks are bypassed and nothing is sandboxed.");
      say(`Workers: project domain lanes → Hermes → DeepSeek V4.1 Flash (${configuredWorkerEffort}).`);
    } else if (mode === "unattended") {
      say("Execution: unattended without workers.");
    } else {
      say("Execution: CHECKED. Claude Code permission checks apply and workers are disabled. " +
        "For multi-agent runs, read 'force modes' first, then pass --unattended.");
    }
    if (mcpNames.length > 0) {
      say(`MCP servers: ${mcpNames.join(", ")}.`);
      if (mode === "checked") {
        say(`MCP tools need an allow rule such as "mcp__${mcpNames[0]}" in ~/.claude/settings.json in checked mode.`);
      }
    }

    // ---- 13. prompt ------------------------------------------------------
    const promptKind: PromptKind =
      prevRun !== undefined && project.state !== "ready" ? "resume" : "start";
    const prompt = renderPrompt({
      kind: promptKind,
      orchestrator: orch,
      repo,
      name: project.name,
      specHash: spec.hash,
      planPath: join(planDir, PLAN_FILE),
      planGuide: join(planTools, "docs", "implementation-plan.md"),
      workerRunner,
      workerEffort: configuredWorkerEffort,
      workflowPath: workflowFile,
      delegation,
      webTools: config.webTools,
      workerProof: "Local host execution; no hard filesystem or network isolation.",
      planValidation: storedPlan.state === "invalid" ? `invalid (${storedPlan.reason})` : storedPlan.state,
      recovery: report === null ? undefined : renderRecovery(report),
      prevRun:
        prevRun === undefined
          ? undefined
          : {
              id: prevRun.id,
              state: prevRun.endState ?? project.state,
              exitCode: prevRun.exitCode,
            },
    });
    const promptFile = join(runDir, "prompt.md");
    writeFileSync(promptFile, prompt.endsWith("\n") ? prompt : `${prompt}\n`);

    // ---- 14. resume decision --------------------------------------------
    const resumeSid =
      prevRun !== undefined &&
      prevRun.orchestrator === orch &&
      prevRun.specHash === spec.hash &&
      prevRun.endState !== "completed" &&
      typeof prevRun.sessionId === "string" &&
      prevRun.sessionId !== "" &&
      !fresh
        ? prevRun.sessionId
        : null;

    // ---- 15. argv --------------------------------------------------------
    const newSessionId = randomUUID();
    const codexTail = [
      "--skip-git-repo-check",
      "--json",
      "-o",
      join(runDir, "last.md"),
      "-m", MODELS.codex,
      "-c", 'model_reasoning_effort="low"',
      "-",
    ];
    let argv: string[];
    if (orch === "claude") {
      argv = [
        "-p",
        "--model",
        MODELS.claude,
        "--effort",
        "low",
        "--output-format",
        "stream-json",
        "--verbose",
        ...(mcpNames.length > 0 ? ["--mcp-config", mcpConfigFile] : []),
        ...(mode === "unattended" ? ["--permission-mode", "bypassPermissions"] : checkedClaudeArgs(planDir)),
        "--append-system-prompt-file",
        promptFile,
      ];
      if (resumeSid !== null) argv.push("--resume", resumeSid);
      else argv.push("--session-id", newSessionId);
    } else if (resumeSid !== null) {
      // exec-level options (profile, cwd) must precede the resume subcommand.
      argv = ["exec", ...localCodexArgs(), ...codexMcpArgs(config.mcpServers), "-C", repo, "resume", resumeSid, ...codexTail];
    } else {
      argv = ["exec", ...localCodexArgs(), ...codexMcpArgs(config.mcpServers), "-C", repo, ...codexTail];
    }
    const blockerCounts = new Map<string, number>();
    for (const raw of (readFileInside(repo, "PROGRESS.md") ?? "").split("\n")) {
      const line = raw.trim();
      if (line.startsWith("BLOCKED:")) blockerCounts.set(line, (blockerCounts.get(line) ?? 0) + 1);
    }

    // Minimal per-run git identity: the sandbox denies ~/.gitconfig (credential
    // helpers, includes), so git gets only user.name/user.email from it.
    const gitConfigFile = join(runDir, "gitconfig");
    writeFileSync(gitConfigFile, minimalGitConfig(), { mode: 0o600 });

    const gitIdentity = { GIT_CONFIG_GLOBAL: gitConfigFile, GIT_CONFIG_NOSYSTEM: "1" };
    const env: NodeJS.ProcessEnv = {
      ...filterEnv(io.env, orch, config.forward),
      ...gitIdentity,
      HERMES_HOME: projectHome,
      DS_REASONING: configuredWorkerEffort,
      FORCE_RUN_ID: runId,
      FORCE_PROJECT_ID: id,
      FORCE_SPEC_HASH: spec.hash,
      FORCE_NODE: process.execPath,
      FORCE_PLAN_VALIDATOR: join(planTools, "runtime", "check-plan" + SOURCE_EXT),
      FORCE_RUN_DIR: runDir,
      FORCE_REPO: repo,
      FORCE_HOME_DIR: home,
      ...(delegation ? { FORCE_WORKER_RUNNER: workerRunner } : {}),
    };
    // Verification commands are written by the agent: no provider credentials.
    const checkEnv: NodeJS.ProcessEnv = { ...filterEnv(io.env, "check", config.forward), ...gitIdentity };

    // ---- 16./17. spawn, record, stream ----------------------------------
    const redact = buildRedactor([join(homedir(), ".hermes", ".env"), join(projectHome, ".env")],
      secretValues(io.env, config.forward));
    const stdoutLog = join(runDir, "stdout.log");
    const stderrLog = join(runDir, "stderr.log");
    let denialTool: string | null = null;
    let sessionId: string | null = resumeSid;
    let spawnError: Error | null = null;
    let sessionUnavailable = false;

    const trackSession = (value: string): void => {
      if (value === "") return;
      sessionId = value;
      if (reg.getRun(runId) !== undefined) reg.updateRun(runId, { sessionId: value });
    };

    const handleEvent = (event: Record<string, unknown>): string => {
      let label = typeof event.type === "string" ? event.type : "event";
      if (orch === "claude") {
        if (event.type === "system" && event.subtype === "init") {
          const sid = typeof event.session_id === "string" ? event.session_id : "";
          trackSession(sid);
          label = `init session=${sid}`;
        } else if (event.type === "assistant") {
          const tool = firstToolUseName(event);
          label = tool === null ? "assistant" : `tool_use ${tool}`;
        } else if (event.type === "result") {
          const denials = Array.isArray(event.permission_denials) ? event.permission_denials : [];
          if (denials.length > 0 && denialTool === null) {
            denialTool = toolNameFrom(denials[0]) ?? "unknown";
          }
          label = "result";
        }
      } else if (event.type === "thread.started") {
        const tid = typeof event.thread_id === "string" ? event.thread_id : "";
        trackSession(tid);
        label = "thread.started";
      } else if (event.type === "item.completed") {
        const item = event.item;
        const kind =
          typeof item === "object" && item !== null && typeof (item as { type?: unknown }).type === "string"
            ? String((item as { type: string }).type)
            : "item";
        label = `item ${kind}`;
      }
      if (denialTool === null && event.type === "error" && typeof event.message === "string" && /permission denied/i.test(event.message)) {
        denialTool = "unknown";
      }
      return describeEvent(event) ?? "";
    };

    let lastPlanSummary = "";
    let lastPlanRead = 0;
    const reportPlan = (): void => {
      if (Date.now() - lastPlanRead < 1000) return;
      lastPlanRead = Date.now();
      const stored = readPlan(home, id, spec);
      if (stored.state !== "valid") return;
      const phase = stored.plan.phases.find(phase => phase.state === "running") ??
        stored.plan.phases.find(phase => phase.state !== "verified");
      const tasks = phase?.tasks.filter(task => task.state === "running").map(task => task.id).join(", ");
      const summary = phase ? "Phase " + phase.id + " · " + phase.description + (tasks ? " · task " + tasks : "") : "Plan: " + stored.plan.state;
      if (summary !== lastPlanSummary) { lastPlanSummary = summary; say(summary); }
    };
    reportPlan();

    const onStdoutLine = (line: string): void => {
      const safe = redact(line);
      appendFileSync(eventsPath, `${safe}\n`);
      appendFileSync(stdoutLog, `${safe}\n`);
      let parsed: unknown = null;
      try {
        parsed = JSON.parse(safe) as unknown;
      } catch {
        parsed = null;
      }
      const label =
        typeof parsed === "object" && parsed !== null
          ? handleEvent(parsed as Record<string, unknown>)
          : clip(safe, 160);
      reportPlan();
      if (label) say(`[${orch}] ${redact(label)}`);
    };

    let child: ChildProcess;
    try {
      child = io.spawn(orch, argv, { cwd: repo, env, stdio: ["pipe", "pipe", "pipe"] });
    } catch (error) {
      warn(`Failed to spawn ${orch}: ${message(error)}`);
      return 3;
    }

    child.on("error", (error: Error) => {
      spawnError = error;
    });
    child.stdin?.on("error", () => {
      /* the child may exit before reading the prompt */
    });
    const stdout = child.stdout;
    if (stdout !== null) {
      const reader = createInterface({ input: stdout, crlfDelay: Infinity });
      reader.on("line", onStdoutLine);
    }
    if (child.stderr !== null) {
      const reader = createInterface({ input: child.stderr, crlfDelay: Infinity });
      reader.on("line", (line) => {
        if (resumeSid !== null && /no rollout found for thread id|no conversation found with session ID|no session found with ID/i.test(line)) {
          sessionUnavailable = true;
        }
        const safe = redact(line);
        appendFileSync(stderrLog, safe + "\n");
        if (/error|failed|retry|reconnect|denied|warning/i.test(safe)) warn(`[${orch}] ${clip(safe, 400)}`);
      });
    }
    const exitPromise = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>(
      (resolve) => {
        child.on("close", (code, signal) => resolve({ code, signal }));
      },
    );

    let killTimer: NodeJS.Timeout | null = null;
    const killChild = (signal: NodeJS.Signals = "SIGTERM"): void => {
      if (killTimer !== null || child.exitCode !== null || child.signalCode !== null) return;
      try {
        child.kill(signal);
      } catch {
        return;
      }
      killTimer = setTimeout(() => {
        try {
          child.kill("SIGKILL");
        } catch {
          /* already gone */
        }
      }, deps.killGraceMs);
      killTimer.unref();
    };

    try {
      // Resumed Claude conversations can retain the original system prompt.
      // Send run-specific recovery facts as the new turn as well.
      child.stdin?.end(orch === "claude" && promptKind === "start"
        ? "Begin. Follow the appended FORCE instructions.\n" : prompt);
    } catch {
      /* the child may already be gone */
    }

    const recoveryId =
      report === null
        ? null
        : ((
            reg
              .prepare("SELECT id FROM recoveries WHERE project_id = ? ORDER BY id DESC LIMIT 1")
              .get(id) as { id?: number } | undefined
          )?.id ?? null);
    try {
      reg.insertRun({
        id: runId,
        projectId: id,
        orchestrator: orch,
        promptKind,
        sessionId: resumeSid,
        resumedSession: resumeSid !== null,
        eventsPath,
        model: MODELS[orch],
        effort: "low",
        pid: child.pid ?? null,
        prevRunId: prevRun?.id ?? null,
        recoveryId,
        specHash: spec.hash,
        startedAt: new Date(startMs).toISOString(),
      });
      if (sessionId !== null && sessionId !== resumeSid) {
        reg.updateRun(runId, { sessionId });
      }
      setStateVia(reg, id, "running");
    } catch (error) {
      warn(`Failed to record the run: ${message(error)}`);
      killChild();
      return 1;
    }

    // Approval/hash watchdog. Host workers are operationally scoped, not contained.
    let interrupted = false;
    const onSigint = (): void => {
      interrupted = true;
      stopRunWorkers(home, id, repo, runId);
      killChild("SIGINT");
    };
    const onSigterm = (): void => {
      interrupted = true;
      stopRunWorkers(home, id, repo, runId);
      killChild();
    };
    process.on("SIGINT", onSigint);
    process.on("SIGTERM", onSigterm);
    process.off("SIGINT", cancelStartup);
    process.off("SIGTERM", cancelStartup);

    let guardianFailed = false;
    const timer = setInterval(() => {
      try {
        const currentSpec = readSpec(repo);
        if (!currentSpec?.statusApproved || currentSpec.hash !== spec.hash) {
          guardianFailed = true;
          warn("Approved specification changed; stopping this run.");
          killChild();
        }
      } catch (error) {
        guardianFailed = true;
        warn("Could not verify the specification: " + message(error));
        killChild();
      }
    }, deps.guardianIntervalMs);
    timer.unref();

    // ---- 19./20. exit + state machine -----------------------------------
    const exit = await exitPromise;
    clearInterval(timer);
    process.off("SIGINT", onSigint);
    process.off("SIGTERM", onSigterm);
    if (killTimer !== null) clearTimeout(killTimer);

    reg.updateRun(runId, {
      endedAt: new Date(io.now()).toISOString(),
      exitCode: exit.code,
    });

    if (orch === "codex") {
      try {
        const last = readFileInside(runDir, "last.md", 4 * 1024 * 1024);
        if (last !== null) writeFileInside(runDir, "last.md", redact(last), 0o600);
      } catch {
        warn("Could not safely redact the Codex final-response file.");
      }
    }
    const progress = readFileInside(repo, "PROGRESS.md") ?? "";
    const newBlockedLine = progress
      .split("\n")
      .map((l) => l.trim())
      .find((line) => {
        if (!line.startsWith("BLOCKED:")) return false;
        const previous = blockerCounts.get(line) ?? 0;
        if (previous === 0) return true;
        blockerCounts.set(line, previous - 1);
        return false;
      });
    const blockedMatch = newBlockedLine === undefined ? null : /^BLOCKED:\s*(.*)$/.exec(newBlockedLine);
    const specMatches = (): boolean => {
      try {
        const current = readSpec(repo);
        return current?.hash === spec.hash && current.statusApproved && reg.getApproval(id, spec.hash) !== undefined;
      } catch {
        return false;
      }
    };
    const signalled = interrupted || exit.signal !== null;
    const candidate = readPlan(home, id, spec);

    const workerRoot = laneRoot(home, id);
    const contention = candidate.state === "valid" && candidate.plan.phases.flatMap(phase => phase.tasks)
      .filter(task => task.state !== "verified").map(task => workerBlock(workerRoot, spec.hash, task.id))
      .find(block => block?.run === runId &&
        recoverWorkerLocks(workerRoot, [block.lockName], false, false, "").some(lock => lock.state !== "unlocked"));

    let final: ProjectState;
    let retryVerification = false;
    if (!specMatches()) {
      final = "awaiting_approval";
      setStateVia(reg, id, final, "Approved specification changed during execution");
    } else if (guardianFailed) {
      final = "blocked";
      setStateVia(reg, id, final, "Approved specification could not be verified");
    } else if (contention && !signalled) {
      final = "blocked";
      setStateVia(reg, id, final, "Worker lock contention for " + contention.task + " on " + contention.lane);
    } else if (blockedMatch !== null) {
      final = "blocked";
      setStateVia(reg, id, final, redact(blockedMatch[1].trim()) || "blocked by the orchestrator");
    } else if (signalled) {
      final = "interrupted";
      setStateVia(reg, id, final, "interrupted");
    } else if (spawnError !== null || exit.code !== 0) {
      final = "failed";
      setStateVia(reg, id, final, spawnError === null ? `exit ${exit.code}` : message(spawnError));
    } else if (denialTool !== null && !(candidate.state === "valid" && candidate.plan.state === "ready_for_verification")) {
      final = "blocked";
      setStateVia(reg, id, final, `permission denied: ${denialTool}`);
    } else if (candidate.state === "invalid" ||
        (candidate.state === "valid" && (candidate.plan.blockers.length > 0 || candidate.plan.ambiguities.length > 0))) {
      final = "blocked";
      setStateVia(reg, id, final, candidate.state === "invalid" ? candidate.reason : "Unresolved plan blockers or ambiguities");
    } else if (candidate.state === "valid" && candidate.plan.state === "ready_for_verification") {
      const head = committedHead(repo);
      const plan = candidate.plan;
      if (head === null || !verifyCommits(repo, head, plan)) {
        final = "blocked";
        setStateVia(reg, id, final, "Plan commits are missing or outside the current Git history");
      } else {
        setStateVia(reg, id, "verifying", "Plan ready for independent verification");
        const controller = new AbortController();
        const stopVerification = (): void => controller.abort();
        process.on("SIGINT", stopVerification);
        process.on("SIGTERM", stopVerification);
        let allPassed = true;
        let verificationUnavailable = false;
        const checkIds: string[] = [];
        try {
          for (const check of plan.checks) {
            if (controller.signal.aborted || !specMatches()) break;
            let status: number | null = null;
            let diagnostic = "";
            // FORCE runs these itself, outside the agent's permission checks.
            if (mode === "checked" && !await confirmCheck(io, check.command)) {
              verificationUnavailable = true;
              warn("Verification needs your confirmation of each command in an interactive terminal.");
              break;
            }
            try {
              say("Verifying " + check.id + ": " + check.command);
              const result = await deps.runCheck({ repo, head, command: check.command,
                env: checkEnv, timeoutMs: VERIFY_TIMEOUT_MS, signal: controller.signal });
              status = result.status;
              if (result.output) {
                const safeOutput = redact(result.output).slice(-65_536);
                appendFileSync(stdoutLog, safeOutput + "\n");
                if (status !== 0) diagnostic = safeOutput.trim().split("\n").at(-1)?.slice(0, 180) ?? "";
              }
            } catch (error) {
              warn(`Verification failed to run: ${redact(message(error))}`);
            }
            const passed = status === 0;
            say("Check " + check.id + ": " + (passed ? "passed" : "failed (exit " + status + ")"));
            allPassed &&= passed;
            checkIds.push(check.id);
            reg.addVerification({
              projectId: id, runId, command: redact(check.command), passed, exitCode: status,
              summary: check.id + ": " + (passed ? "passed" : status === null ? "interrupted or unavailable" : "exit " + status) +
                (diagnostic === "" ? "" : " · " + diagnostic),
            });
          }
        } catch (error) {
          verificationUnavailable = true;
          warn(`Verification setup failed: ${redact(message(error))}`);
        } finally {
          process.off("SIGINT", stopVerification);
          process.off("SIGTERM", stopVerification);
        }
        const after = readPlan(home, id, spec);
        if (!specMatches()) {
          final = "awaiting_approval";
          setStateVia(reg, id, final, "Approved specification changed during verification");
        } else if (controller.signal.aborted) {
          final = "interrupted";
          setStateVia(reg, id, final, "Verification interrupted");
        } else if (verificationUnavailable) {
          final = "blocked";
          setStateVia(reg, id, final, "Verification setup failed");
        } else if (committedHead(repo) !== head || after.state !== "valid" || after.hash !== candidate.hash) {
          final = "blocked";
          setStateVia(reg, id, final, "Git HEAD or implementation plan changed during verification");
        } else if (!allPassed || checkIds.length !== plan.checks.length) {
          final = "failed";
          setStateVia(reg, id, final, "Independent verification failed");
          retryVerification = true;
        } else {
          final = "completed";
          reg.recordCompletion(id, { runId, specHash: spec.hash, planHash: candidate.hash, head, checkIds, at: new Date(io.now()).toISOString() });
        }
      }
    } else {
      final = "interrupted";
      setStateVia(reg, id, final, "No plan ready for verification");
    }

    if (final !== "completed") reg.updateRun(runId, { endState: final, endedAt: new Date(io.now()).toISOString() });
    const reason = reg.getProject(id)?.blockReason;
    if (final === "interrupted" && !signalled) say("Work remains; continuing from the persistent plan.");
    say(`Final state: ${final}${reason ? " — " + redact(reason) : ""}`);
    if (mode === "checked" && denialTool !== null && final === "blocked") {
      say(`Claude Code denied ${denialTool}. Add a narrow allow rule to ~/.claude/settings.json, or see 'force modes'.`);
    }
    const recoverable = /timeout|timed out|temporar|rate.limit|retry|connection|HTTP 5|failed test|tests failed|git.*(?:denied|lock)|index.lock/i.test(reason ?? "");
    if (final === "blocked" && contention) return WORKER_LOCK_BLOCKED_EXIT;
    return final === "completed" ? 0 : final === "failed" && sessionUnavailable ? "restart_session" : retryVerification ? "repair_verification" :
      !signalled && !guardianFailed && (blockedMatch === null || recoverable) && (final === "interrupted" || final === "failed" || (final === "blocked" && (denialTool !== null || recoverable))) ? "continue_work" : 1;
  } finally {
    process.off("SIGINT", cancelStartup);
    process.off("SIGTERM", cancelStartup);
    if (locked && lockProject !== null) releaseLock(reg, lockProject, runId);
    reg.close();
  }
}

/** `[user]` section only, values read host-side from the global git config. */
export function minimalGitConfig(): string {
  const get = (key: string, fallback: string): string => {
    try {
      const v = execFileSync("git", ["config", "--global", "--get", key], { encoding: "utf8", timeout: 5000 }).trim();
      return /^[^\n\r\]\["\\]{1,200}$/.test(v) ? v : fallback;
    } catch {
      return fallback;
    }
  };
  const name = get("user.name", "FORCE orchestrator");
  const email = get("user.email", "force@localhost");
  return `[user]\n\tname = ${name}\n\temail = ${email}\n[core]\n\tfsmonitor = false\n`;
}

async function confirmCheck(io: CliIo, command: string): Promise<boolean> {
  if (!io.stdinIsTTY || !io.stdoutIsTTY) return false;
  io.stdout.write("Run this verification command on your machine? Type y to run it:\n" + JSON.stringify(command) + "\n");
  return (await io.readLine()).trim().toLowerCase() === "y";
}

/**
 * Claude Code's own checks. Edits in the repository and the plan directory and
 * local Git commits are allowed; everything else follows your user settings.
 * Repository settings are excluded so a project cannot grant itself access.
 */
function checkedClaudeArgs(planDir: string): string[] {
  return ["--permission-mode", "acceptEdits", "--setting-sources", "user", "--add-dir", planDir,
    "--allowedTools", "Bash(git add *)", "Bash(git commit *)", "Bash(git status *)", "Bash(git diff *)", "Bash(git log *)"];
}

function localCodexArgs(): string[] {
  return ["-s", "danger-full-access", "-c", 'approval_policy="never"',
    "-c", "features.network_proxy=false"];
}

/** `-c mcp_servers.<name>.*` entries; JSON literals are valid TOML values. */
function codexMcpArgs(servers: ForceConfig["mcpServers"]): string[] {
  return Object.entries(servers).flatMap(([name, server]) => [
    "-c", `mcp_servers.${name}.command=${JSON.stringify(server.command)}`,
    "-c", `mcp_servers.${name}.args=${JSON.stringify(server.args)}`,
  ]);
}
