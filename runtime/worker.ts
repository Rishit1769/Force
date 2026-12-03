import { spawn, execFileSync } from "node:child_process";
import { appendFileSync, mkdirSync, unlinkSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, relative, join } from "node:path";
import { randomUUID } from "node:crypto";
import { createInterface } from "node:readline";
import { readFileInside, resolveInside, writeFileInside } from "../src/core/safefs.ts";
import { workerReasoning } from "../src/core/workerLanes.ts";
import { buildRedactor } from "../src/core/redact.ts";

const env = process.env;
const repo = env.FORCE_REPO!;
const redact = buildRedactor([join(homedir(), ".hermes", ".env"), join(env.HERMES_HOME || join(homedir(), ".hermes"), ".env")]);
async function main(): Promise<number> {
  const [brief, output] = process.argv.slice(2);
  if (!repo || !brief?.startsWith("/") || !output?.startsWith("/") || brief === output) throw Error("Usage: run-worker.sh <absolute project brief> <absolute project output>");
  const briefRel = relative(repo, brief);
  const outputRel = relative(repo, output);
  resolveInside(repo, briefRel); resolveInside(repo, outputRel);
  const task = readFileInside(repo, briefRel);
  if (!task?.trim()) throw Error("Worker brief is missing or empty.");
  execFileSync(env.FORCE_NODE!, [env.FORCE_PLAN_VALIDATOR!], { stdio: "inherit" });
  writeFileInside(repo, outputRel, "", 0o600);
  const recordDir = join(env.FORCE_HOME_DIR!, "worker-state", env.FORCE_PROJECT_ID!);
  mkdirSync(recordDir, { recursive: true, mode: 0o700 });
  const record = join(recordDir, randomUUID() + ".json");
  const recordData = { pid: process.pid, repo, runId: env.FORCE_RUN_ID,
    executor: process.argv[1], brief, startedAt: new Date().toISOString() };
  const prompt = `Repository: ${repo}\nTask scope: only the files and work in the brief below. Execute tools in this repository.\nHost execution has no hard filesystem or network isolation. Never inspect or print credentials, modify unrelated repositories, run destructive operations outside this repository, commit, push or deploy. Preserve dream_build.md exactly.\n\n${task}`;
  const log = (line: string) => appendFileSync(output, redact(line) + "\n");
  const child = spawn(env.FORCE_DS_BIN!, ["-"], { cwd: repo,
    env: { ...env, DS_REASONING: workerReasoning(env), PATH: dirname(env.FORCE_HERMES_BIN!) + ":" + env.FORCE_CLIENT_PATH },
    detached: process.platform !== "win32", stdio: ["pipe", "pipe", "pipe"] });
  writeFileInside(recordDir, relative(recordDir, record), JSON.stringify({ ...recordData, childPid: child.pid }), 0o600);
  process.stdout.write("Worker launched: " + briefRel + " (pid " + child.pid + ")\n");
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
  const timer = setTimeout(() => { log("Recoverable worker timeout after 20 minutes; review partial output before retry."); stop(); }, 20 * 60 * 1000);
  for (const stream of [child.stdout, child.stderr]) createInterface({ input: stream, crlfDelay: Infinity }).on("line", log);
  child.stdin.on("error", () => {});
  const finished = new Promise<number>(resolve => {
    child.once("error", error => { log(error.message); });
    child.once("close", code => resolve(stopping ? 130 : code ?? 1));
  });
  child.stdin.end(prompt);
  try {
    const status = await finished;
    log("EXIT=" + status);
    process.stdout.write("Worker completed: " + briefRel + " exit=" + status + "; output: " + outputRel + "\n");
    return status;
  } finally {
    clearTimeout(timer); process.off("SIGINT", stop); process.off("SIGTERM", stop);
    try { unlinkSync(record); } catch { /* stale records are ignored by recovery */ }
  }
}
try { process.exitCode = await main(); }
catch (error) { process.stderr.write(redact(error instanceof Error ? error.message : String(error)) + "\n"); process.exitCode = 3; }
