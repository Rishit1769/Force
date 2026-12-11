import { spawn, execFileSync, type ExecFileSyncOptionsWithStringEncoding } from "node:child_process";
import { appendFileSync, closeSync, constants, linkSync, mkdirSync, openSync, realpathSync, statSync, unlinkSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, relative, join } from "node:path";
import { randomUUID } from "node:crypto";
import { createInterface } from "node:readline";
import { readFileInside, resolveInside, writeFileInside } from "../src/core/safefs.ts";
import { requireWorkerProtocol, WorkerProtocolError, WORKER_PROTOCOL_EXIT } from "../src/core/workerProtocol.ts";
import { processIdentity, WorkerLockBlocked, WORKER_LOCK_BLOCKED_EXIT, type Lease } from "../src/core/workerLock.ts";
import { readPlan } from "../src/core/plan.ts";
import { readSpec } from "../src/core/spec.ts";
import {
  acquireLane, assignment, hashText, laneRoot, MODEL, primerPath, PROVIDER, REASONING, readRecord,
  recordTask, recordWorkerBlock, rotation, savePrimer, validDomain, workerReasoning, workerToolsets, workerTaskBody, writeRecord, type LaneState, type Primer,
} from "../src/core/workerLanes.ts";
import { firstRequest, logPosition, sessionUsage, usageDelta } from "../src/core/workerUsage.ts";
import { buildRedactor } from "../src/core/redact.ts";
import { filterEnv, secretValues } from "../src/core/env.ts";

const env = process.env;
const forward = (env.FORCE_ENV_FORWARD ?? "").split(",").filter(Boolean);
const TOOLSETS = workerToolsets(env.FORCE_WORKER_WEB_TOOLS === "1");
const repo = env.FORCE_REPO!;
const redact = buildRedactor([join(homedir(), ".hermes", ".env"), join(env.HERMES_HOME || join(homedir(), ".hermes"), ".env")], secretValues(env, forward));
const home = env.FORCE_HOME_DIR!;
const project = env.FORCE_PROJECT_ID!;
const specHash = env.FORCE_SPEC_HASH!;
const hermesHome = env.HERMES_HOME || join(homedir(), ".hermes");
const stableRules = `Repository: ${repo}
Worker protocol: follow the scoped brief and check the current Git status and relevant files before editing. On a follow-up, reuse your domain knowledge and re-read only changed files or exact specification anchors needed for this task. Take the conservative reading and state assumptions. Never inspect or print credentials, modify unrelated repositories, perform destructive operations outside the repository, commit, push or deploy. Preserve dream_build.md exactly. Report changed files, verification you actually ran, and optional LANE NOTES for orchestrator review.`;

function planForRun() {
  const spec = readSpec(repo);
  if (!spec?.statusApproved || spec.hash !== specHash) throw new Error("Approved specification has changed.");
  const stored = readPlan(home, project, spec);
  if (stored.state !== "valid") throw new Error("An approved, readable implementation plan is required.");
  return stored.plan;
}

function promotePrimer(root: string, domain: string, taskId: string, file: string): number {
  if (!validDomain(domain) || !/^[a-z0-9][a-z0-9_.-]{0,79}$/i.test(taskId) || !file?.startsWith("/")) {
    throw new Error("Usage: run-worker.sh --primer <domain> <verified plan task ID> <absolute notes file>");
  }
  const task = planForRun().phases.flatMap(phase => phase.tasks).find(item => item.id.toUpperCase() === taskId.toUpperCase());
  const mapping = readRecord<{ domain: string }>(root, join("assignments", specHash, taskId.toUpperCase() + ".json"));
  if (mapping?.domain !== domain || task?.state !== "verified" || task.commits.length === 0) {
    throw new Error("Primer promotion requires a verified, committed task assigned to that domain.");
  }
  for (const commit of task.commits) {
    execFileSync("git", ["-C", repo, "merge-base", "--is-ancestor", commit, "HEAD"], { stdio: "ignore" });
  }
  const text = readFileInside(repo, relative(repo, file), 6001);
  if (!text) throw new Error("Primer notes must be a readable file in the assigned repository.");
  const release = acquireLane(root, "primer--" + domain);
  try {
    const primer = savePrimer(root, specHash, domain, redact(text), task.id);
    process.stdout.write("Verified domain primer " + domain + " revision " + primer.revision + "\n");
    return 0;
  } finally { release(); }
}

async function main(): Promise<number> {
  const [brief, output] = process.argv.slice(2);
  const root = laneRoot(home, project);
  requireWorkerProtocol(root, env.FORCE_WORKER_PROTOCOL);
  if (brief === "--primer") return promotePrimer(root, output, process.argv[4], process.argv[5]);
  if (!repo || !brief?.startsWith("/") || !output?.startsWith("/") || brief === output) throw Error("Usage: run-worker.sh <absolute project brief> <absolute project output>");
  const briefRel = relative(repo, brief);
  const outputRel = relative(repo, output);
  resolveInside(repo, briefRel); resolveInside(repo, outputRel);
  const task = readFileInside(repo, briefRel);
  if (!task?.trim()) throw Error("Worker brief is missing or empty.");
  execFileSync(env.FORCE_NODE!, [env.FORCE_PLAN_VALIDATOR!], { stdio: "inherit" });
  const chosen = assignment(task);
  const plan = planForRun();
  const phase = plan.phases.find(item => item.tasks.some(t => t.id.toUpperCase() === chosen.task));
  const planned = phase?.tasks.find(t => t.id.toUpperCase() === chosen.task);
  if (!planned || planned.state === "verified") throw new Error("Worker brief must name a current, unverified plan task.");
  const lock = (name: string) => {
    try { return acquireLane(root, name, chosen.task); }
    catch (error) {
      if (error instanceof WorkerLockBlocked) {
        recordWorkerBlock(root, specHash, { task: chosen.task, lane: chosen.lane, lockName: name,
          reason: error.reason, run: env.FORCE_RUN_ID!, at: new Date().toISOString() });
      }
      throw error;
    }
  };
  const taskRelease = lock("task--" + hashText(chosen.task).slice(0, 24));
  try {
    const release = lock(chosen.lane);
    try {
      const mappingPath = join("assignments", specHash, chosen.task + ".json");
      const mapping = readRecord<{ domain: string }>(root, mappingPath);
      if (mapping && mapping.domain !== chosen.domain) throw new Error("Task is already assigned to domain " + mapping.domain);
      if (!mapping) writeRecord(root, mappingPath, { domain: chosen.domain });
      const seed = plan.requirements.filter(requirement => planned.requirementIds.some(id => id.toUpperCase() === requirement.id.toUpperCase()))
        .slice(0, 10).map(requirement => "dream_build.md:" + requirement.source.startLine + "–" + requirement.source.endLine + " · " + requirement.description.slice(0, 180));
      const path = primerPath(specHash, chosen.domain);
      const primerRelease = lock("primer--" + chosen.domain);
      let primer: Primer;
      try {
        primer = readRecord<Primer>(root, path) ?? savePrimer(root, specHash, chosen.domain, redact([
          "Domain: " + chosen.domain, "Approved spec: " + specHash, ...seed,
          "Initial scope: " + planned.components.slice(0, 12).map(component => component.slice(0, 120)).join(", "),
          "Use the approved task's acceptance checks and verify current state before implementation.",
        ].join("\n")), null);
      } finally { primerRelease(); }
      return await runWorker(root, chosen, primer, brief, briefRel, output, outputRel, task, [taskRelease, release]);
    } finally { release(); }
  } finally { taskRelease(); }
}

function fileIdentity(file: string): string {
  try { const stat = statSync(file); return realpathSync(file) + ":" + stat.size + ":" + stat.mtimeMs; }
  catch { return "unavailable"; }
}

function checkoutIdentity(): string {
  const options: ExecFileSyncOptionsWithStringEncoding = { encoding: "utf8", timeout: 5000, stdio: ["ignore", "pipe", "ignore"] };
  try { return execFileSync("git", ["-C", repo, "symbolic-ref", "--quiet", "HEAD"], options).trim(); }
  catch { return execFileSync("git", ["-C", repo, "rev-parse", "--verify", "HEAD"], options).trim(); }
}

async function runWorker(root: string, chosen: ReturnType<typeof assignment>, primer: Primer, brief: string,
  briefRel: string, output: string, outputRel: string, task: string, leases: Lease[]): Promise<number> {
  const exe = env.FORCE_HERMES_BIN!;
  const context = [hermesHome,
    fileIdentity(exe), fileIdentity(join(hermesHome, "config.yaml")),
    fileIdentity(join(hermesHome, "hermes-agent", "run_agent.py")),
    checkoutIdentity()];
  const scope = [specHash, hashText(stableRules), MODEL, PROVIDER, TOOLSETS];
  const fingerprint = hashText(JSON.stringify([...scope, ...context]));
  const hermesEffort = workerReasoning(env);
  const path = join("lanes", chosen.lane + ".json");
  const stored = readRecord<LaneState>(root, path);
  const before = stored?.session ? sessionUsage(hermesHome, stored.session, repo) : null;
  const witness = (entry: typeof before) => entry ? hashText(JSON.stringify([entry.systemHash, entry.toolsHash,
    entry.usage.modelCalls, entry.usage.toolCalls])) : null;
  const pinnedPrimer = stored?.primerRevision === undefined ? null : readRecord<Primer>(root,
    primerPath(specHash, chosen.domain).replace(/\.json$/, "." + stored.primerRevision + ".json"));
  // Hermes applies the reasoning flag per invocation, even when resuming.
  const compatibleFingerprint = stored && ["medium", REASONING].some(effort =>
    stored.fingerprint === hashText(JSON.stringify([...scope, effort, ...context])))
    ? stored.fingerprint : fingerprint;
  const reason = rotation(stored, compatibleFingerprint, Date.now(), before)
    ?? (stored?.witness !== witness(before) ? "session changed outside FORCE" : pinnedPrimer === null ? "pinned primer unavailable" : null);
  const applied = reason === null ? pinnedPrimer! : primer;
  const stable = stableRules + "\n\n## Domain primer (revision " + applied.revision + ")\n" + applied.text;
  const resume = reason === null ? stored!.session! : null;
  const started = new Date().toISOString();
  const boundary = logPosition(hermesHome);
  const id = randomUUID();
  // An unclean exit poisons this session before any provider work starts.
  writeRecord(root, path, { session: resume, tasks: resume ? stored!.tasks : 0, last: Date.now(), failed: true, fingerprint });
  const delta = workerTaskBody(task);
  const prompt = (resume ? "## Next task · same domain and scope rules" : stable + "\n\n## Task") + "\n" + delta;
  execFileSync("git", ["-C", repo, "status", "--porcelain=v1", "--untracked-files=no"], { stdio: "ignore", timeout: 5000 });
  const parentPid = Number(env.FORCE_LAUNCH_PID);
  const parentIdentity = Number.isSafeInteger(parentPid) && parentPid > 1 ? processIdentity(parentPid) : null;
  if (env.FORCE_LAUNCH_PID && !parentIdentity) throw new Error("FORCE launcher has exited.");
  try {
    linkSync(resolveInside(repo, outputRel), output + ".previous-" + id);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  writeFileInside(repo, outputRel, "", 0o600);
  const recordDir = join(env.FORCE_HOME_DIR!, "worker-state", env.FORCE_PROJECT_ID!);
  mkdirSync(recordDir, { recursive: true, mode: 0o700 });
  const record = join(recordDir, randomUUID() + ".json");
  const recordData = { pid: process.pid, repo, runId: env.FORCE_RUN_ID,
    executor: process.argv[1], brief, startedAt: new Date().toISOString() };
  const log = (line: string) => {
    const fd = openSync(resolveInside(repo, outputRel), constants.O_WRONLY | constants.O_APPEND | constants.O_CREAT | constants.O_NOFOLLOW, 0o600);
    try { appendFileSync(fd, redact(line) + "\n"); } finally { closeSync(fd); }
  };
  log("FORCE lane " + chosen.lane + (resume ? " resuming " + resume : " fresh session (" + reason + ")"));
  let session: string | null = null;
  const capture = (line: string) => {
    const match = /^session_id:\s*([\w-]{1,160})\s*$/.exec(line);
    if (match) {
      session = match[1];
      for (const lease of leases) {
        try { lease.update({ session }); } catch { /* task history records the session on exit */ }
      }
    }
    log(line);
  };
  const args = ["chat", "--query-file", "-", "-Q", "--provider", PROVIDER, "-m", MODEL,
    "-t", TOOLSETS, "--reasoning", hermesEffort, ...(resume ? ["--resume", resume] : [])];
  const recordBase = { id, project, run: env.FORCE_RUN_ID!, specHash, task: chosen.task, domain: chosen.domain, lane: chosen.lane,
    model: MODEL, brief: briefRel, started, rotation: reason, contextBefore: resume ? before?.anchor ?? null : null };
  const promptEvidence = { stableHash: hashText(stable), stableBytes: Buffer.byteLength(stable),
    submittedHash: hashText(prompt), submittedBytes: Buffer.byteLength(prompt) };
  const pending = { ...recordBase, durationMs: null, session: resume, mode: "unconfirmed", exit: null,
    verificationAtExit: "no exit recorded", contextAfter: null, first: null, usage: null,
    prompt: { ...promptEvidence, systemHash: null, systemBytes: null, toolsHash: null, toolsBytes: null } } as const;
  recordTask(root, pending);
  // Gate provider work until both locks identify the detached process group.
  const child = spawn("/bin/bash", ["-c", 'IFS= read -r gate && [ "$gate" = FORCE_START ] && exec "$@"', "force-worker", exe, ...args], { cwd: repo,
    env: { ...filterEnv(env, "worker", forward), PATH: dirname(exe) + ":" + env.FORCE_CLIENT_PATH },
    detached: process.platform !== "win32", stdio: ["pipe", "pipe", "pipe"] });
  const invocation = child.pid === undefined ? {} : { hermesEffort };
  let stopping = false;
  const stop = () => {
    if (stopping || child.exitCode !== null || child.signalCode !== null) return;
    stopping = true;
    try { process.kill(process.platform === "win32" ? child.pid! : -child.pid!, "SIGTERM"); } catch { /* exited */ }
    const timer = setTimeout(() => {
      if (child.exitCode === null && child.signalCode === null) {
        try { process.kill(process.platform === "win32" ? child.pid! : -child.pid!, "SIGKILL"); } catch { /* exited */ }
      }
    }, 5000); timer.unref();
  };
  process.once("SIGINT", stop); process.once("SIGTERM", stop);
  const parentWatch = parentIdentity && setInterval(() => {
    try { if (processIdentity(parentPid) !== parentIdentity) stop(); }
    catch { /* a failed probe does not prove termination */ }
  }, 1000);
  const timer = setTimeout(() => { log("Recoverable worker timeout after 20 minutes; review partial output before retry."); stop(); }, 20 * 60 * 1000);
  for (const stream of [child.stdout, child.stderr]) createInterface({ input: stream, crlfDelay: Infinity }).on("line", capture);
  child.stdin.on("error", () => {});
  const finished = new Promise<number>(resolve => {
    child.once("error", error => { log(error.message); });
    child.once("close", code => resolve(stopping ? 130 : code ?? 1));
  });
  try {
    if (child.pid !== undefined) {
      for (const lease of leases) lease.update({ group: child.pid, session: resume });
    }
    if (child.pid !== undefined) {
      recordTask(root, { ...pending, ...invocation });
      writeFileInside(recordDir, relative(recordDir, record), JSON.stringify({ ...recordData, ...invocation, childPid: child.pid }), 0o600);
    }
    process.stdout.write("Worker launched: " + briefRel + " (pid " + child.pid + ")\n");
    child.stdin.end("FORCE_START\n" + prompt);
    const status = await finished;
    log("EXIT=" + status);
    const confirmed = session !== null && (!resume || session === resume);
    const after = session ? sessionUsage(hermesHome, session, repo) : null;
    writeRecord(root, path, { session, tasks: (resume ? stored!.tasks : 0) + (status === 0 && confirmed ? 1 : 0),
      last: Date.now(), failed: status !== 0 || !confirmed, fingerprint, witness: witness(after), primerRevision: applied.revision });
    recordTask(root, {
      ...recordBase, ...invocation, durationMs: Date.now() - Date.parse(started), session,
      mode: confirmed ? (resume ? "resumed" : "fresh") : "unconfirmed", exit: status,
      verificationAtExit: status === 0 ? "pending orchestrator review" : "worker failed", contextAfter: after?.anchor ?? null,
      first: confirmed && session ? firstRequest(hermesHome, boundary, session) : null,
      usage: confirmed ? usageDelta(before?.usage ?? null, after?.usage ?? null, resume !== null) : null,
      prompt: { ...promptEvidence,
        systemHash: after?.systemHash ?? null, systemBytes: after?.systemBytes ?? null,
        toolsHash: after?.toolsHash ?? null, toolsBytes: after?.toolsBytes ?? null },
    });
    process.stdout.write("Worker completed: " + briefRel + " exit=" + status + "; output: " + outputRel + "\n");
    return status;
  } finally {
    child.stdin.destroy();
    await finished;
    if (parentWatch) clearInterval(parentWatch);
    clearTimeout(timer); process.off("SIGINT", stop); process.off("SIGTERM", stop);
    try { unlinkSync(record); } catch { /* stale records are ignored by recovery */ }
  }
}
try { process.exitCode = await main(); }
catch (error) {
  const details = redact(error instanceof Error ? error.message : String(error));
  const blocked = error instanceof WorkerLockBlocked;
  process.stderr.write((blocked ? "BLOCKED: worker lock contention. " : "") + details + "\n");
  process.exitCode = blocked ? WORKER_LOCK_BLOCKED_EXIT : error instanceof WorkerProtocolError ? WORKER_PROTOCOL_EXIT : 3;
}
