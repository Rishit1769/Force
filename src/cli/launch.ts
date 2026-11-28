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
  realpathSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { auditMainHermes, auditProxyLog, auditWorkerSessions, type Finding } from "../core/audit.ts";
import { acquireLock, pidAlive, releaseLock } from "../core/lock.ts";
import { PLAN_FILE, planDirectory, readPlan } from "../core/plan.ts";
import { committedHead, verificationArgs, verifyCommits } from "../core/verification.ts";
import { forceHome, projectId } from "../core/paths.ts";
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
import { listEscapingSymlinks, readFileInside, removeSymlink, resolveInside, writeFileInside } from "../core/safefs.ts";
import { readSpec } from "../core/spec.ts";
import { loadForceConfig, type ForceConfig } from "../core/runtime/config.ts";
import {
  ensureNetworks as ensureNetworksReal,
  ensureProxy as ensureProxyReal,
  type EnsureProxyOptions,
} from "../core/runtime/docker.ts";
import { ensureDockerRunning } from "../core/runtime/dockerStart.ts";
import {
  canary as canaryReal,
  CANARY_TASK,
  runGate as runGateReal,
  type CanaryResult,
  type GateContext,
  type GateResult,
} from "../core/runtime/gate.ts";
import { startGateway as startGatewayReal, type GatewayHandle } from "../core/runtime/gateway.ts";
import {
  ensureProjectHome as ensureProjectHomeReal,
  projectHermesHome,
  type ProjectHomeResult,
} from "../core/runtime/hermesHome.ts";
import { assertNoBypass, claudeSettings, codexArgs, findLeasePaths } from "../core/runtime/policy.ts";
import { installWorkerLauncher, refreshProjectRunner } from "../core/runtime/workerLauncher.ts";
import { resolveRepo } from "./common.ts";
import { defaultIo, type CliIo } from "./init.ts";

const GUARDIAN_MS = 10_000;
const KILL_GRACE_MS = 10_000;
const VERIFY_TIMEOUT_MS = 30 * 60 * 1000;
const USAGE_TIMEOUT_MS = 20_000;

const MODELS: Record<Orchestrator, string> = {
  claude: "claude-opus-5-5",
  codex: "gpt-6.2-sol",
};

/** Injectable seams; production defaults wire the real modules. */
export interface LaunchDeps {
  gate: (ctx: GateContext) => GateResult;
  startGateway: (home: string, executable: string, signal?: AbortSignal) => GatewayHandle | Promise<GatewayHandle>;
  ensureNetworks: (id: string) => void;
  ensureProxy: (opts: EnsureProxyOptions) => void;
  canary: (home: string, repo: string, cfg: ForceConfig, launcher: string, signal?: AbortSignal) => CanaryResult | Promise<CanaryResult>;
  ensureProjectHome: (opts: { repo: string; id: string; cfg: ForceConfig }) => ProjectHomeResult;
  ensureDocker: typeof ensureDockerRunning;
  runDocker: (args: string[], timeoutMs: number, signal?: AbortSignal) => { status: number | null; output?: string } | Promise<{ status: number | null; output?: string }>;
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
    gate: runGateReal,
    startGateway: startGatewayReal,
    ensureNetworks: ensureNetworksReal,
    ensureProxy: ensureProxyReal,
    canary: canaryReal,
    ensureProjectHome: (opts) => ensureProjectHomeReal(opts),
    ensureDocker: ensureDockerRunning,
    runDocker: async (args, timeout, signal) => {
      const docker = process.env.FORCE_DOCKER || "docker";
      const { status, output } = await new Promise<{ status: number | null; output: string }>((resolve) => {
        execFile(docker, args, { timeout, signal, killSignal: "SIGKILL", maxBuffer: 4 * 1024 * 1024 }, (error, stdout, stderr) => {
          resolve({
            status: error === null ? 0 : typeof error.code === "number" ? error.code : null,
            output: [stdout, stderr].filter(Boolean).join("\n"),
          });
        });
      });
      if (status === null) {
        // The daemon can keep a container alive when its CLI disconnects.
        const name = args[args.indexOf("--name") + 1];
        await new Promise<void>((resolve) => {
          execFile(docker, ["rm", "-f", name], { timeout: 10_000, killSignal: "SIGKILL" }, () => resolve());
        });
      }
      return { status, output };
    },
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
        const paths = execFileSync("which", bin === "ds" ? ["-a", bin] : [bin], {
          encoding: "utf8",
          stdio: ["ignore", "pipe", "ignore"],
        }).trim().split("\n").filter(Boolean);
        if (bin !== "ds") return paths[0] ?? null;
        const oldShim = join(forceHome(), "bin", "ds");
        return paths.find((path) => path !== oldShim && realpathSync(path) !== oldShim) ?? null;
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

function readAllowList(file: string): { entries: string[]; invalid: string[] } {
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch {
    return { entries: [], invalid: [] };
  }
  const entries: string[] = [];
  const invalid: string[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (line === "" || line.startsWith("#")) continue;
    if (!/^[a-z0-9.-]+$/.test(line)) {
      invalid.push(line);
      continue;
    }
    if (!entries.includes(line)) entries.push(line);
  }
  return { entries, invalid };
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
 * `force claude` / `force codex`: preflight, isolation gate, spawn, guardian
 * and the run state machine. Fails closed: nothing spawns before the gate.
 */
export async function cmdLaunch(orch: Orchestrator, args: string[], io: LaunchIo): Promise<number> {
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
      if (attempt < maxCorrectionRuns) io.stdout.write("Independent checks failed. Resuming for correction.\n");
    }
  }
  return 1;
}

async function launchOnce(
  orch: Orchestrator,
  args: string[],
  io: LaunchIo,
): Promise<number | "repair_verification" | "restart_session"> {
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

  const reg = openRegistry();
  let runId = "";
  let locked = false;
  let lockProject: string | null = null;
  let gateway: GatewayHandle | null = null;
  const startup = new AbortController();
  const cancelStartup = () => startup.abort();
  process.on("SIGINT", cancelStartup);
  process.on("SIGTERM", cancelStartup);
  try {
    // ---- 1. registration -------------------------------------------------
    const registered = reg.getProjectByPath(repo) ?? reg.getProject(projectId(repo));
    if (registered === undefined) {
      warn("Run force init first.");
      return 3;
    }
    const id = registered.id;
    lockProject = id;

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
    for (const bin of [orch, "hermes", "ds", "docker"]) {
      const found = deps.which(bin);
      if (found === null) {
        warn(bin + " not found on PATH.");
        return 3;
      }
      binaries.set(bin, found);
    }

    // ---- 5. quota (best effort) -----------------------------------------
    if (!assumeYes) {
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
        hermesHome: projectHermesHome(id),
      });
      if (report.activeWorkers.length > 0) {
        warn(`Workers still running for ${repo}: ${report.activeWorkers.length}. Wait or stop them first.`);
        return 3;
      }
      reg.addRecovery({ projectId: id, reportJson: JSON.stringify(report) });
    }

    // ---- 7b. docker engine ----------------------------------------------
    // Start Docker Desktop only for orchestrator launches; never stop it.
    const docker = await deps.ensureDocker({ log: say });
    if (!docker.ok) {
      const detail = docker.detail;
      setStateVia(reg, id, "blocked", `docker unavailable: ${detail}`);
      reg.addSecurityEvent({
        severity: "high",
        kind: "docker_unavailable",
        detail,
        projectId: id,
        runId,
      });
      warn(`Docker unavailable: ${detail}`);
      return 3;
    }

    // ---- 8. runtime ------------------------------------------------------
    const relativePlanDir = join("plans", id, spec.hash);
    const planDir = planDirectory(id, spec.hash, home);
    const installDir = fileURLToPath(new URL("../../", import.meta.url));
    let cfg: ForceConfig;
    let projectHome: string;
    let configHash: string;
    let allowConnect: string[] = [];
    try {
      mkdirSync(resolveInside(home, relativePlanDir), { recursive: true, mode: 0o700 });
      if (resolveInside(home, relativePlanDir) !== planDirectory(id, spec.hash, resolveInside(home, "."))) {
        throw new Error("Unsafe plan directory.");
      }
      mkdirSync(resolveInside(home, join("worker-state", id)), { recursive: true, mode: 0o700 });
      cfg = loadForceConfig(home);
      const ensured = deps.ensureProjectHome({ repo, id, cfg });
      projectHome = ensured.home;
      configHash = ensured.configHash;
      deps.ensureNetworks(id);
      const allow = readAllowList(join(home, "projects", id, "egress.allow"));
      allowConnect = allow.entries;
      if (allow.invalid.length > 0) {
        warn(`Ignoring invalid egress.allow entries: ${allow.invalid.join(", ")}`);
      }
      deps.ensureProxy({
        id,
        allowConnect,
        proxyDir: join(installDir, "runtime", "proxy"),
        logDir: join(home, "logs", "egress"),
        image: cfg.worker.image,
      });
      reg.upsertRuntime({
        projectId: id,
        hermesHome: projectHome,
        configHash,
        network: `force-int-${id}`,
        proxy: `force-proxy-${id}`,
        egressAllow: allowConnect.join(","),
      });
      const backup = refreshProjectRunner(repo, home, id, reg);
      if (backup !== null) say("Updated the FORCE-managed worker runner. Backup at " + backup);
    } catch (error) {
      const detail = clip(message(error), 300);
      // Fail closed and record the blocker: no worker runtime, no orchestrator.
      setStateVia(reg, id, "blocked", `isolation runtime unavailable: ${detail}`);
      reg.addSecurityEvent({ severity: "high", kind: "isolation_runtime_unavailable", detail, projectId: id, runId });
      warn(`Runtime setup failed: ${detail}`);
      return 3;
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
      "runtime/check-plan.ts", "src/core/paths.ts", "src/core/plan.ts",
      "src/core/safefs.ts", "src/core/spec.ts", "docs/implementation-plan.md",
    ]) {
      const target = join(planTools, rel);
      mkdirSync(dirname(target), { recursive: true, mode: 0o700 });
      copyFileSync(join(installDir, rel), target);
    }
    writeFileSync(join(planTools, "package.json"), '{"type":"module"}', { mode: 0o600 });


    // ---- 10./11. gateway + isolation gate --------------------------------
    let gate: GateResult;
    let canaryResult: CanaryResult | undefined;
    let workerRunner = "";
    const gateContext = { id, repo, home: projectHome, configHash, cfg, allowConnect };
    try {
      gate = deps.gate(gateContext);
      if (gate.ok) {
        const hermesBin = process.env.FORCE_HERMES || binaries.get("hermes")!;
        gateway = await deps.startGateway(projectHome, hermesBin, startup.signal);
        say((gateway.reused ? "Reusing" : "Started") + " dedicated project gateway pid " + gateway.child.pid + ".");

        try {
          const privatePaths = [join(home, "force.db"), join(homedir(), ".hermes", ".env"),
            ...reg.listProjects().filter((entry) => entry.id !== id).map((entry) => entry.path)];
          workerRunner = installWorkerLauncher(installDir, join(planTools, "worker"), {
            HERMES_HOME: projectHome, FORCE_RUN_ID: runId, FORCE_RUN_DIR: runDir,
            FORCE_REPO: repo, FORCE_HOME_DIR: home, FORCE_PROJECT_ID: id, FORCE_SPEC_HASH: spec.hash,
            FORCE_NODE: process.execPath, FORCE_PLAN_VALIDATOR: join(planTools, "runtime", "check-plan.ts"),
            FORCE_DS_BIN: binaries.get("ds")!, FORCE_HERMES_BIN: hermesBin,
            FORCE_CLIENT_PATH: io.env.PATH ?? "", FORCE_CONFIG_HASH: configHash,
            FORCE_GATEWAY_PID: String(gateway.child.pid ?? ""), FORCE_GATEWAY_START: String(gateway.startTime ?? ""), FORCE_MAX_WORKERS: String(cfg.worker.maxConcurrent),
          }, CANARY_TASK + "\nHost-only paths: " + JSON.stringify(privatePaths));
          canaryResult = await deps.canary(projectHome, repo, cfg, workerRunner, startup.signal);
        } catch (error) {
          canaryResult = { ok: false, detail: clip(message(error), 300) };
        }
        gate = deps.gate({ ...gateContext, gatewayPid: gateway.child.pid, gatewayStartTime: gateway.startTime });
      }
    } catch (error) {
      gate = { ok: false, results: [{ check: "runtime.preflight", ok: false, detail: clip(message(error), 300) }] };
    }
    const redactRuntime = buildRedactor([join(homedir(), ".hermes", ".env"), join(projectHome, ".env")]);
    writeFileInside(runDir, "runtime.json", redactRuntime(JSON.stringify({
      projectId: id, runId, home: projectHome, configHash,
      gateway: gateway === null ? null : {
        pid: gateway.child.pid, startTime: gateway.startTime, reused: gateway.reused ?? false,
      },
      gate, canary: canaryResult ?? null,
    }, null, 2)), 0o600);
    for (const entry of gate.results) {
      reg.addGateResult({
        checkName: entry.check,
        ok: entry.ok,
        detail: entry.detail,
        projectId: id,
        runId,
      });
    }
    reg.addGateResult({
      checkName: "canary",
      ok: canaryResult?.ok === true,
      detail: canaryResult?.detail ?? "Skipped because the static isolation gate failed",
      projectId: id,
      runId,
    });
    const failedChecks = [
      ...gate.results.filter((entry) => !entry.ok).map((entry) => entry.check),
      ...(canaryResult?.ok === false ? ["canary"] : []),
    ];
    if (!gate.ok || canaryResult?.ok !== true) {
      if (gateway !== null) await gateway.stop();
      if (startup.signal.aborted) {
        setStateVia(reg, id, "interrupted", "Startup interrupted");
        warn("Startup interrupted; dedicated runtime cleanup finished.");
        return 130;
      }
      const detail = failedChecks.join(", ") || "runtime.preflight";
      setStateVia(reg, id, "blocked", `isolation check failed: ${detail}`);
      reg.addSecurityEvent({
        severity: "high",
        kind: "isolation_gate_failed",
        detail,
        projectId: id,
        runId,
      });
      warn(`Isolation check failed: ${detail}`);
      if (canaryResult?.ok === false) warn(canaryResult.detail);
      return 3;
    }

    if (readSpec(repo)?.hash !== spec.hash) {
      await gateway?.stop();
      setStateVia(reg, id, "awaiting_approval", "Approved specification changed before launch");
      warn("dream_build.md changed during preflight. Re-approve with force init.");
      return 3;
    }

    // ---- 12. sandbox policy ---------------------------------------------
    const others = reg.listProjects().filter((entry) => entry.id !== id);
    const ctx = {
      repo,
      id,
      home: projectHome,
      runDir,
      forceHome: home,
      userHome: homedir(),
      otherRepos: others.map((entry) => entry.path),
      otherHomes: others.map((entry) => projectHermesHome(entry.id)),
      allowDomains: cfg.orchestrator.allowDomains,
      leasePaths: findLeasePaths(projectHome),
      planDir,
    };
    let settingsFile = "";
    let policyArgs: string[] = [];
    try {
      if (orch === "claude") {
        settingsFile = join(runDir, "claude-settings.json");
        writeFileSync(settingsFile, `${JSON.stringify(claudeSettings(ctx), null, 2)}\n`, {
          mode: 0o600,
        });
        chmodSync(settingsFile, 0o600);
      } else {
        policyArgs = codexArgs(ctx);
      }
    } catch (error) {
      warn(`Sandbox policy generation failed: ${message(error)}`);
      if (gateway !== null) await gateway.stop();
      return 3;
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
      workerProof: canaryResult.detail,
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
      ...policyArgs,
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
        "--permission-mode",
        "acceptEdits",
        "--settings",
        settingsFile,
        "--append-system-prompt-file",
        promptFile,
      ];
      if (resumeSid !== null) argv.push("--resume", resumeSid);
      else argv.push("--session-id", newSessionId);
    } else if (resumeSid !== null) {
      // exec-level options (profile, cwd) must precede the resume subcommand.
      argv = ["exec", "-p", "dslab", "-C", repo, "resume", resumeSid, ...codexTail];
    } else {
      argv = ["exec", "-p", "dslab", "-C", repo, ...codexTail];
    }
    try {
      assertNoBypass(argv);
    } catch (error) {
      warn(message(error));
      if (gateway !== null) await gateway.stop();
      return 3;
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

    const env: NodeJS.ProcessEnv = {
      ...io.env,
      GIT_CONFIG_GLOBAL: gitConfigFile,
      GIT_CONFIG_NOSYSTEM: "1",
      HERMES_HOME: projectHome,
      DS_TOOLSETS: "terminal,file,todo",
      FORCE_RUN_ID: runId,
      FORCE_PROJECT_ID: id,
      FORCE_SPEC_HASH: spec.hash,
      FORCE_NODE: process.execPath,
      FORCE_PLAN_VALIDATOR: join(planTools, "runtime", "check-plan.ts"),
      FORCE_RUN_DIR: runDir,
      FORCE_REPO: repo,
      FORCE_HOME_DIR: home,
      FORCE_MAX_WORKERS: String(cfg.worker.maxConcurrent),
      FORCE_WORKER_RUNNER: workerRunner,
    };

    // ---- 16./17. spawn, record, stream ----------------------------------
    const redact = buildRedactor([join(homedir(), ".hermes", ".env"), join(projectHome, ".env")]);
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
      return label;
    };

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
      say(`[${orch}] ${clip(label, 200)}`);
    };

    let child: ChildProcess;
    try {
      child = io.spawn(orch, argv, { cwd: repo, env, stdio: ["pipe", "pipe", "pipe"] });
    } catch (error) {
      warn(`Failed to spawn ${orch}: ${message(error)}`);
      if (gateway !== null) await gateway.stop();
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
        appendFileSync(stderrLog, redact(line) + "\n");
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
      if (gateway !== null) await gateway.stop();
      return 1;
    }

    // ---- 18. guardian ----------------------------------------------------
    const egressLog = join(home, "logs", "egress", `${id}.jsonl`);
    const sinceEpochSec = Math.floor(startMs / 1000);
    const seen = new Set<string>();
    const highFindings: Finding[] = [];
    const recordFinding = (finding: Finding): void => {
      const key = `${finding.kind}\u0000${finding.detail}`;
      if (seen.has(key)) return;
      seen.add(key);
      reg.addSecurityEvent({
        severity: finding.severity,
        kind: finding.kind,
        detail: finding.detail,
        sessionId: finding.sessionId ?? null,
        projectId: id,
        runId,
      });
      if (finding.severity === "high") highFindings.push(finding);
    };
    const sweepSymlinks = (): void => {
      for (const link of listEscapingSymlinks(repo)) {
        try {
          removeSymlink(repo, link.path);
        } catch {
          continue;
        }
        recordFinding({
          severity: "high",
          kind: "symlink_escape",
          detail: `${link.path} -> ${link.target}`,
        });
      }
    };
    let shimLines = 0;
    const ingestShim = (): void => {
      let text: string;
      try {
        text = readFileSync(join(runDir, "shim", "events.jsonl"), "utf8");
      } catch {
        return;
      }
      const lines = text.split(/\r?\n/).filter((line) => line.trim() !== "");
      for (let index = shimLines; index < lines.length; index += 1) {
        let entry: Record<string, unknown>;
        try {
          entry = JSON.parse(lines[index]) as Record<string, unknown>;
        } catch {
          continue;
        }
        const kind = typeof entry.kind === "string" ? entry.kind : "shim_event";
        const detail = `${String(entry.path ?? "?")} -> ${String(entry.target ?? "?")}`;
        recordFinding({ severity: kind === "symlink_escape" ? "high" : "warn", kind, detail });
      }
      shimLines = lines.length;
    };
    const runAudits = (): void => {
      for (const finding of auditWorkerSessions({ hermesHome: projectHome, sinceEpochSec })) {
        recordFinding(finding);
      }
      for (const finding of auditProxyLog({
        logFile: egressLog,
        sinceIso: new Date(startMs).toISOString(),
      })) {
        recordFinding(finding);
      }
    };

    let interrupted = false;
    const onSigint = (): void => {
      interrupted = true;
      killChild("SIGINT");
    };
    const onSigterm = (): void => {
      interrupted = true;
      killChild();
    };
    process.on("SIGINT", onSigint);
    process.on("SIGTERM", onSigterm);
    process.off("SIGINT", cancelStartup);
    process.off("SIGTERM", cancelStartup);

    let guardianFailed = false;
    const failIsolation = (names: string[]): void => {
      if (guardianFailed) return;
      guardianFailed = true;
      const detail = names.join(", ");
      reg.addSecurityEvent({
        severity: "high",
        kind: "isolation_lost",
        detail,
        projectId: id,
        runId,
      });
      setStateVia(reg, id, "blocked", `isolation check failed: ${detail}`);
      if (gateway !== null) void gateway.stop();
      killChild();
    };
    const timer = setInterval(() => {
      try {
        const currentSpec = readSpec(repo);
        if (!currentSpec?.statusApproved || currentSpec.hash !== spec.hash) {
          failIsolation(["approved specification changed"]);
          return;
        }
        const tick = deps.gate({ id, repo, home: projectHome, configHash, cfg, allowConnect, gatewayPid: gateway?.child.pid, gatewayStartTime: gateway?.startTime });
        if (!tick.ok) {
          const names = tick.results.filter((entry) => !entry.ok).map((entry) => entry.check);
          failIsolation(names.length > 0 ? names : ["isolation"]);
          return;
        }
        sweepSymlinks();
        ingestShim();
        runAudits();
      } catch (error) {
        failIsolation([`guardian: ${clip(message(error), 120)}`]);
      }
    }, deps.guardianIntervalMs);
    timer.unref();

    // ---- 19./20. exit + state machine -----------------------------------
    const exit = await exitPromise;
    clearInterval(timer);
    process.off("SIGINT", onSigint);
    process.off("SIGTERM", onSigterm);
    if (killTimer !== null) clearTimeout(killTimer);
    if (gateway !== null) await gateway.stop();

    try {
      sweepSymlinks();
      ingestShim();
      runAudits();
      for (const finding of auditMainHermes({
        mainStateDb: join(homedir(), ".hermes", "state.db"),
        repo,
        sinceEpochSec,
      })) {
        recordFinding(finding);
      }
    } catch {
      /* audit is best effort; the run state still has to settle */
    }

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

    let final: ProjectState;
    let retryVerification = false;
    if (!specMatches()) {
      final = "awaiting_approval";
      setStateVia(reg, id, final, "Approved specification changed during execution");
    } else if (guardianFailed || highFindings.length > 0) {
      final = "blocked";
      setStateVia(reg, id, final, guardianFailed ? "isolation check failed" : `security: ${highFindings[0].kind}`);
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
        let verificationIsolationFailed = false;
        const checkIds: string[] = [];
        try {
          for (const check of plan.checks) {
            if (controller.signal.aborted || !specMatches()) break;
            const checkGate = deps.gate({ id, repo, home: projectHome, configHash, cfg, allowConnect });
            if (!checkGate.ok) {
              verificationIsolationFailed = true;
              break;
            }
            let status: number | null = null;
            let diagnostic = "";
            try {
              const argv = verificationArgs({
                id, repo, command: check.command, head, worker: cfg.worker, name: `force-verify-${runId}-${checkIds.length + 1}`,
              });
              const result = await deps.runDocker(argv, VERIFY_TIMEOUT_MS, controller.signal);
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
            allPassed &&= passed;
            checkIds.push(check.id);
            reg.addVerification({
              projectId: id, runId, command: redact(check.command), passed, exitCode: status,
              summary: check.id + ": " + (passed ? "passed" : status === null ? "interrupted or unavailable" : "exit " + status) +
                (diagnostic === "" ? "" : " · " + diagnostic),
            });
          }
        } catch (error) {
          verificationIsolationFailed = true;
          warn(`Verification isolation check failed: ${redact(message(error))}`);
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
        } else if (verificationIsolationFailed) {
          final = "blocked";
          setStateVia(reg, id, final, "Verification isolation gate failed");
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
    say(`Final state: ${final}`);
    return final === "completed" ? 0 : final === "failed" && sessionUnavailable ? "restart_session" : retryVerification ? "repair_verification" : 1;
  } finally {
    process.off("SIGINT", cancelStartup);
    process.off("SIGTERM", cancelStartup);
    try {
      await gateway?.stop();
    } finally {
      if (locked && lockProject !== null) releaseLock(reg, lockProject, runId);
      reg.close();
    }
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
