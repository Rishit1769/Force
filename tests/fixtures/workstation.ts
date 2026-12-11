/**
 * A disposable FORCE home with one busy project and one empty one, for
 * dashboard tests and screenshots. No model or orchestrator is started: runs,
 * attempts and logs are written directly, and lock owners are idle Node
 * processes.
 */
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { projectId } from "../../src/core/paths.ts";
import { openRegistry } from "../../src/core/registry.ts";
import { acquireLane, laneRoot, recordTask, recordWorkerBlock, type WorkerTaskRecord } from "../../src/core/workerLanes.ts";

const LOCK_MODULE = pathToFileURL(join(import.meta.dirname, "../../src/core/workerLock.ts")).href;

const TASKS: [string, string][] = [
  ["T-F01", "Registry schema and migrations"], ["T-F02", "Spec parser"], ["T-F03", "Plan validator"],
  ["T-F04", "Lane lock manager"], ["T-F05", "Worker launcher"], ["T-F06", "Recovery journal"],
  ["T-F07", "WAL checkpoint"], ["T-F08", "Status command"], ["T-F09", "Release checklist"],
];

export function seedWorkstation(now = Date.now()) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "force-demo-")));
  const home = join(root, "force"), repo = join(root, "atlas-service"), empty = join(root, "empty-project");
  const briefs = join(repo, "docs/review/briefs"), outputs = join(repo, "docs/review/runs");
  for (const dir of [home, briefs, outputs, empty]) mkdirSync(dir, { recursive: true });
  const at = (minutes: number) => new Date(now - minutes * 60_000).toISOString();

  const spec = "# Atlas service\n\nStatus: APPROVED\n\n## Requirements\n\nStore tasks durably.\n\n## Tests\n\nRun the suite.\n";
  writeFileSync(join(repo, "dream_build.md"), spec);
  const git = (...args: string[]) => execFileSync("git", ["-C", repo, "-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", ...args],
    { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  execFileSync("git", ["init", "-q", "-b", "feature/atlas-storage", repo], { stdio: "ignore" });
  git("add", "dream_build.md");
  git("commit", "-q", "-m", "docs: approve atlas specification");
  const head = git("rev-parse", "HEAD");

  const id = projectId(repo);
  const hash = createHash("sha256").update(spec).digest("hex");
  const source = { startLine: 1, endLine: spec.split("\n").length };
  const states: Record<string, string> = { "T-F01": "verified", "T-F02": "verified", "T-F03": "verified", "T-F04": "running", "T-F05": "running", "T-F06": "running" };
  const phase = (phaseId: string, description: string, state: string, dependsOn: string[], ids: string[]) => ({
    id: phaseId, description, state, dependsOn,
    tasks: ids.map(taskId => ({
      id: taskId, description: TASKS.find(t => t[0] === taskId)![1], state: states[taskId] ?? "pending",
      components: ["src/" + taskId.toLowerCase()], requirementIds: ["R1"],
      commits: states[taskId] === "verified" ? [head] : [],
      evidence: states[taskId] === "verified" ? ["node --test passed after review"] : [],
    })),
  });
  const plan = {
    version: 1, specHash: hash, reviewedThroughLine: source.endLine, state: "active",
    requirements: [{ id: "R1", description: "Store tasks durably.", source }], exclusions: [],
    phases: [
      phase("P1", "Foundations", "verified", [], ["T-F01", "T-F02"]),
      phase("P2", "Planning core", "running", ["P1"], ["T-F03", "T-F04"]),
      phase("P3", "Worker execution", "running", ["P1"], ["T-F05", "T-F06"]),
      phase("P4", "Durability", "pending", ["P2", "P3"], ["T-F07", "T-F08"]),
      phase("P5", "Release", "blocked", ["P4"], ["T-F09"]),
    ],
    conditions: [{ id: "C1", description: "Tasks survive restart.", source, requirementIds: ["R1"], checkIds: ["K1"] }],
    checks: [{ id: "K1", kind: "test", command: "node --test" }],
    blockers: ["Release checklist needs a maintainer decision on version numbering."],
    ambiguities: [],
  };
  mkdirSync(join(home, "plans", id, hash), { recursive: true });
  writeFileSync(join(home, "plans", id, hash, "implementation-plan.json"), JSON.stringify(plan));

  const previous = "r-" + "20260101010101" + "-0a0a0a", current = "r-" + "20260101020202" + "-1b1b1b";
  for (const run of [previous, current]) mkdirSync(join(home, "runs", run), { recursive: true });
  const event = (value: object) => JSON.stringify(value);
  writeFileSync(join(home, "runs", current, "events.jsonl"), [
    event({ type: "system", subtype: "init", timestamp: at(48), model: "fixture" }),
    ...Array.from({ length: 40 }, (_, i) => event({ type: i % 3 === 0 ? "user" : "assistant", timestamp: at(47 - i), message: { content: `fixture event ${i + 1}: reviewed worker output` } })),
    event({ type: "assistant", timestamp: at(1), message: { content: "<img src=x onerror=alert(1)> is shown as text" } }),
  ].join("\n") + "\n");
  writeFileSync(join(home, "runs", current, "stderr.log"),
    Array.from({ length: 6000 }, (_, i) => `stderr line ${i + 1} ${i % 500 === 0 ? "warning: slow filesystem " + "x".repeat(300) : "ok"}`).join("\n") + "\n");

  const reg = openRegistry(join(home, "force.db"));
  reg.upsertProject({ id, name: "atlas-service", path: repo, state: "running", specHash: hash, specStatus: "APPROVED" });
  reg.upsertProject({ id: projectId(empty), name: "empty-project", path: empty });
  reg.recordApproval(id, hash, "fixture");
  reg.insertRun({ id: previous, projectId: id, orchestrator: "codex", promptKind: "start", startedAt: at(180) });
  reg.updateRun(previous, { endState: "interrupted", endedAt: at(120) });
  reg.insertRun({ id: current, projectId: id, orchestrator: "claude", promptKind: "resume", startedAt: at(48), pid: process.pid,
    eventsPath: join(home, "runs", current, "events.jsonl"), prevRunId: previous });
  reg.addVerification({ projectId: id, runId: current, command: "node --test", passed: false, exitCode: 1, summary: "1 failing: worker launcher" });
  reg.addVerification({ projectId: id, runId: current, command: "node --test tests/plan.test.ts", passed: true, exitCode: 0 });
  reg.close();

  const lanes = laneRoot(home, id);
  mkdirSync(lanes, { recursive: true });
  const children: ChildProcess[] = [];
  const stateDir = join(home, "worker-state", id);
  mkdirSync(stateDir, { recursive: true });

  const attempt = (task: string, lane: string, startedAgo: number, minutes: number | null, exit: number | null,
    options: { run?: string; live?: boolean; id?: string; rotation?: WorkerTaskRecord["rotation"] } = {}) => {
    const recordId = options.id ?? randomUUID();
    const run = options.run ?? current;
    const brief = `docs/review/briefs/${task.toLowerCase()}.md`;
    const name = task.toLowerCase() + ".out";
    writeFileSync(join(repo, brief), `# ${task}\n\nFixture brief.\n`);
    recordTask(lanes, {
      id: recordId, project: id, specHash: hash, run, task, domain: lane, lane, model: "deepseek-v4.1-flash", brief,
      started: at(startedAgo), durationMs: minutes === null ? null : minutes * 60_000, session: "ses-" + recordId.slice(0, 8),
      mode: "fresh", rotation: options.rotation ?? null, exit,
      verificationAtExit: exit === null ? "no exit recorded" : exit === 0 ? "pending orchestrator review" : "worker failed",
      contextBefore: null, contextAfter: null, first: null, usage: null,
      prompt: { stableHash: "", stableBytes: 0, submittedHash: "", submittedBytes: 0, systemHash: null, systemBytes: null, toolsHash: null, toolsBytes: null },
    });
    writeFileSync(join(outputs, name), `${task} fixture output\nrunning checks\n${exit === null ? "" : "EXIT=" + exit + "\n"}`);
    if (options.live) {
      const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)", "fixture-hermes", join(repo, brief)], { stdio: "ignore" });
      children.push(child);
      writeFileSync(join(stateDir, recordId + ".json"), JSON.stringify({ pid: child.pid, repo, runId: run, executor: "fixture-hermes", brief: join(repo, brief), startedAt: at(startedAgo) }));
    }
  };
  const retry = (task: string) => {
    const next = randomUUID();
    writeFileSync(join(outputs, `${task.toLowerCase()}.out.previous-${next}`), `${task} first attempt\nEXIT=1\n`);
    return next;
  };

  attempt("T-F01", "storage", 170, 22, 0, { run: previous });
  attempt("T-F02", "parser", 165, null, null, { run: previous });
  attempt("T-F01", "storage", 47, 8, 0);
  attempt("T-F02", "parser", 46, 11, 0, { rotation: "previous task failed or was interrupted" });
  attempt("T-F03", "planning", 37, 9, 0);
  attempt("T-F05", "launcher", 34, 7, 1);
  const retried = retry("T-F05");
  attempt("T-F05", "launcher", 24, 10, 0, { id: retried, rotation: "previous task failed or was interrupted" });
  attempt("T-F06", "storage", 33, null, null);
  const second = retry("T-F06");
  attempt("T-F06", "storage", 14, null, null, { id: second, live: true, rotation: "previous task failed or was interrupted" });
  attempt("T-F04", "planning", 19, null, null, { live: true });

  recordWorkerBlock(lanes, hash, { task: "T-F07", lane: "storage", lockName: "storage", reason: "live worker or child process group", run: current, at: at(6) });

  // Leases left behind by processes that have exited: one is later recovered, one stays stale.
  const abandon = (name: string, task: string) => execFileSync(process.execPath,
    ["--no-warnings", "--input-type=module", "-e", `const { acquireLane } = await import(${JSON.stringify(LOCK_MODULE)}); acquireLane(${JSON.stringify(lanes)}, ${JSON.stringify(name)}, ${JSON.stringify(task)}); process.exit(0);`],
    { env: { ...process.env, FORCE_RUN_ID: previous } });
  abandon("parser", "T-F02");
  acquireLane(lanes, "parser", "T-F02")();
  abandon("launcher", "T-F05");
  const held = [["storage", "T-F06"], ["planning", "T-F04"]].map(([name, task]) => {
    const run = process.env.FORCE_RUN_ID;
    process.env.FORCE_RUN_ID = current;
    try { return acquireLane(lanes, name, task); }
    finally { if (run === undefined) delete process.env.FORCE_RUN_ID; else process.env.FORCE_RUN_ID = run; }
  });
  mkdirSync(join(lanes, "locks", "docs"), { recursive: true });

  return {
    root, home, repo, id, specHash: hash, currentRun: current, previousRun: previous,
    emptyId: projectId(empty),
    dispose() {
      for (const release of held) release();
      for (const child of children) child.kill();
      rmSync(root, { recursive: true, force: true });
    },
  };
}
