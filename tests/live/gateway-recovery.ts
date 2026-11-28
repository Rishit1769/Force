/**
 * Run against a completed tests/live/plan.sh disposable fixture.
 * Uses the public CLI for each launch and existing real Hermes/Docker workers.
 */
import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { homedir } from "node:os";
import { openRegistry } from "../../src/core/registry.ts";
import { projectId } from "../../src/core/paths.ts";
import { planDirectory } from "../../src/core/plan.ts";
import { startGateway, gatewayHealthy, gatewayState } from "../../src/core/runtime/gateway.ts";

const root = process.argv[2];
assert.match(root, /^\/private\/tmp\/force-plan-e2e\.[a-zA-Z0-9]+$/);
const repo = join(root, "project");
const home = join(root, "force");
process.env.FORCE_HOME = home;
const id = projectId(repo);
const runtime = join(home, "hermes", "projects", id);
const cli = join(homedir(), ".local", "bin", "force");

function registry<T>(fn: (reg: ReturnType<typeof openRegistry>) => T): T {
  const reg = openRegistry();
  try { return fn(reg); } finally { reg.close(); }
}
function reset(): void {
  rmSync(join(repo, "greeting.mjs"), { force: true });
  execFileSync("git", ["-C", repo, "add", "-u"]);
  execFileSync("git", ["-C", repo, "commit", "--allow-empty", "-qm", "Reset disposable implementation for lifecycle check"]);
  const project = registry((reg) => reg.getProject(id))!;
  rmSync(join(planDirectory(id, project.specHash!, home), "implementation-plan.json"), { force: true });
  if (project.state === "completed") registry((reg) => reg.setState(id, "ready"));
}
async function launch(orch: "codex" | "claude", options: { fresh?: boolean; interrupt?: boolean; env?: NodeJS.ProcessEnv } = {}) {
  const child = spawn(cli, [orch, ...(options.fresh ? ["--fresh"] : [])], {
    cwd: repo, env: { ...process.env, ...options.env }, stdio: ["ignore", "pipe", "pipe"],
  });
  let log = "";
  let interrupted = false;
  const collect = (chunk: Buffer) => {
    const text = chunk.toString();
    log += text;
    process.stdout.write(text);
    if (options.interrupt && !interrupted && /item command_execution|tool_use Bash/.test(text)) {
      interrupted = true;
      child.kill("SIGTERM");
    }
  };
  child.stdout.on("data", collect);
  child.stderr.on("data", collect);
  const exit = await new Promise<number | null>((resolve, reject) => {
    child.once("error", reject);
    child.once("close", resolve);
  });
  if (options.interrupt) {
    assert.ok(interrupted);
    assert.equal(registry((reg) => reg.getProject(id))?.state, "interrupted");
  } else if (options.env?.FORCE_DOCKER) {
    assert.equal(exit, 3);
    assert.equal(registry((reg) => reg.getProject(id))?.state, "blocked");
  } else {
    assert.equal(exit, 0, log.slice(-1600));
    assert.equal(registry((reg) => reg.getProject(id))?.state, "completed");
    assert.ok(registry((reg) => reg.getCompletion(id, reg.getProject(id)!.specHash!)));
    assert.match(log, /Final state: completed/);
  }
  return log;
}

if (process.argv[3] !== "after-blocked") {
console.log("Consecutive launch after completion with fresh Codex context");
reset();
await launch("codex", { fresh: true });
assert.equal(gatewayHealthy(runtime, gatewayState(runtime)?.pid ?? 0), false);

console.log("Blocked Docker preflight, then recovery and switch to Claude");
reset();
await launch("codex", { env: { FORCE_DOCKER: "/usr/bin/false", FORCE_DOCKER_START_TIMEOUT_SEC: "1" } });
await launch("claude", { fresh: true });

}

console.log("Interrupted Codex followed by same-session resume");
reset();
await launch("codex", { fresh: true, interrupt: true });
await launch("codex");
assert.equal(registry((reg) => reg.latestRun(id))?.resumedSession, true);

console.log("Existing dedicated gateway is borrowed and survives the FORCE run");
reset();
const existing = await startGateway(runtime);
try {
  const pid = existing.child.pid!;
  await launch("claude", { fresh: true });
  assert.ok(gatewayHealthy(runtime, pid, existing.startTime));
  console.log("PASS borrowed gateway survived", pid);
} finally {
  await existing.stop();
}

console.log("Stale running record from a previous process and restart");
reset();
writeFileSync(join(runtime, "gateway_state.json"), JSON.stringify({
  pid: 2147483646, start_time: 1, hermes_home: runtime, gateway_state: "running",
}));
await launch("codex", { fresh: true });
assert.equal(gatewayHealthy(runtime, gatewayState(runtime)?.pid ?? 0), false);
console.log("PASS consecutive, blocked, interrupted, switched, reused, stale and restart lifecycle cases");
