import { agentStatus, interactions, relationships } from "../dashboard/lib/network.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import {
  briefObjective,
  classifyCommand,
  linkTask,
  liveness,
  orchestratorTrace,
  promptContainsBrief,
  stagesFor,
  type Action,
  type PlanTaskLite,
} from "../src/core/activity.ts";
import { openRegistry } from "../src/core/registry.ts";
import { buildActivity } from "../src/server/activity.ts";

const REPO = "/Users/me/Coding /Proj";

test("classifyCommand recognises each activity deterministically", () => {
  const k = (cmd: string): string => classifyCommand(cmd, REPO).kind;
  assert.equal(k(`/bin/zsh -lc 'python3 -m pytest -q tests/unit'`), "testing");
  assert.equal(k("uv run ruff check src"), "testing");
  assert.equal(k(`git commit -m "P1: core"`), "committing");
  assert.equal(classifyCommand(`git commit -m "P1: core"`).text, "git commit: P1: core");
  assert.equal(k("cat > docs/review/briefs/p1.md <<'EOF'\n## Goal\nx\nEOF"), "writing_brief");
  assert.equal(k(`jq '.phases[0].state = "running"' "$plan" > tmp && "$FORCE_NODE" "$FORCE_PLAN_VALIDATOR"`), "planning");
  assert.equal(k("tail -5 docs/review/runs/p1.out"), "reviewing");
  assert.equal(k("git diff --stat"), "reviewing");
  assert.equal(k("sed -n '1,80p' dream_build.md"), "reading_spec");
  assert.equal(k("cd . && grep -n Foo src/a.py"), "inspecting");
  assert.equal(k(`cd "${REPO}" && rg -n bar src`), "inspecting");
  assert.equal(k("while ! grep -q '^EXIT=' docs/review/runs/p1.out; do sleep 5; done"), "waiting_worker");
  assert.equal(k("printf x > src/new.py"), "editing");
  assert.equal(k("make-something --weird"), "unknown");
});

test("worker launches are found even when the repo path contains a space", () => {
  const cmd = `/bin/zsh -lc 'set -e\nDS_LANE=x /bin/bash "/h/.force/runs/r1/plan-tools/worker/run-worker.sh" "${REPO}/docs/review/briefs/p01-messages.md" "${REPO}/docs/review/runs/p01-messages.out"'`;
  const action = classifyCommand(cmd, REPO);
  assert.equal(action.kind, "implementing");
  assert.equal(action.launchedBrief, "p01-messages.md");
});

test("mentioning the runner in a search is not a worker launch", () => {
  for (const cmd of [
    "rg -n 'run-worker.sh' docs",
    "grep run-worker.sh -r .",
    `/bin/zsh -lc "rg -n run-worker.sh ${REPO}/docs/review/briefs/p1.md"`,
    "bash run-worker.sh",
  ]) {
    assert.equal(classifyCommand(cmd, REPO).launchedBrief, undefined, cmd);
  }
});

test("orchestratorTrace pairs Codex items, marks relaunches as corrections and keeps messages", () => {
  const ev = (o: unknown): string => JSON.stringify(o);
  const launch = (id: string): string[] => [
    ev({ type: "item.started", item: { id, type: "command_execution", command: "bash run-worker.sh /r/docs/review/briefs/a.md /r/docs/review/runs/a.out", status: "in_progress" } }),
    ev({ type: "item.completed", item: { id, type: "command_execution", command: "bash run-worker.sh /r/docs/review/briefs/a.md /r/docs/review/runs/a.out", exit_code: 0 } }),
  ];
  const lines = [
    ev({ type: "thread.started", thread_id: "t" }),
    ...launch("i1"),
    ev({ type: "item.started", item: { id: "i2", type: "command_execution", command: "pytest -q" } }),
    ev({ type: "item.completed", item: { id: "i2", type: "command_execution", command: "pytest -q", exit_code: 1 } }),
    ev({ type: "item.completed", item: { id: "i3", type: "agent_message", text: "Tests fail; relaunching." } }),
    ...launch("i4"),
    ev({ type: "item.started", item: { id: "i5", type: "command_execution", command: "git diff" } }),
    "not json",
  ];
  const trace = orchestratorTrace(lines, "/r");
  assert.deepEqual(trace.actions.map((a) => [a.kind, a.status]), [
    ["implementing", "ok"], ["testing", "failed"], ["message", "ok"], ["correcting", "ok"], ["reviewing", "running"],
  ]);
  assert.equal(trace.actions[3].text, "Relaunched worker for a.md");
});

test("orchestratorTrace reads Claude tool use and results but never thinking blocks", () => {
  const lines = [
    JSON.stringify({ type: "assistant", message: { content: [
      { type: "thinking", thinking: "PRIVATE-REASONING" },
      { type: "tool_use", id: "u1", name: "Read", input: { file_path: "/r/dream_build.md" } },
      { type: "tool_use", id: "u2", name: "Edit", input: { file_path: "/r/src/x.ts" } },
      { type: "tool_use", id: "u3", name: "TodoWrite", input: { todos: [{ content: "Write P1 brief", status: "completed" }, { content: "Launch P2 worker", status: "pending" }] } },
    ] } }),
    JSON.stringify({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "u1" }, { type: "tool_result", tool_use_id: "u2", is_error: true }] } }),
  ];
  const trace = orchestratorTrace(lines, "/r");
  assert.equal(JSON.stringify(trace).includes("PRIVATE-REASONING"), false);
  assert.deepEqual(trace.actions.map((a) => [a.kind, a.status]), [["reading_spec", "ok"], ["editing", "failed"], ["planning", "running"]]);
  assert.deepEqual(trace.actions[1].files, ["src/x.ts"]);
  assert.equal(trace.next, "Launch P2 worker");
});

const task = (id: string, state: string, components: string[], evidence: string[] = [], commits: string[] = []): PlanTaskLite =>
  ({ id, description: id, state, components, commits, evidence, phaseId: "P1" });

test("linkTask uses cited sessions, then a unique most-specific component, and refuses ties", () => {
  const tasks = [task("T-dir", "running", ["src/core"]), task("T-file", "running", ["src/core/lineage.py"]), task("T-v", "verified", ["x"], ["Worker local-abc EXIT=0"])];
  assert.equal(linkTask(tasks, "local-abc", [])?.task.id, "T-v");
  assert.equal(linkTask(tasks, null, ["src/core/lineage.py"])?.task.id, "T-file");
  assert.equal(linkTask(tasks, null, ["src/core/messages.py"])?.task.id, "T-dir");
  assert.equal(linkTask([task("A", "running", ["src"]), task("B", "running", ["src"])], null, ["src/a.py"]), null);
  assert.equal(linkTask(tasks, null, ["docs/other.md"]), null);
});

test("stages need evidence; Completed requires a verified plan task", () => {
  const act = (kind: Action["kind"], text: string = kind): Action => ({ kind, text, files: [], status: "ok", at: null });
  const base = { briefExists: true, briefName: "p1.md", commitsTouchingFiles: [] as string[] };
  const running = stagesFor({ ...base, workerActions: [act("inspecting")], afterLaunch: [act("reviewing", "tail p1.out")], workerExit: null, task: null });
  assert.deepEqual(running.filter((s) => s.done).map((s) => s.name), ["assigned", "investigation"], "review needs the worker to have exited");
  const exited = stagesFor({ ...base, workerActions: [act("inspecting"), act("editing"), act("testing")], afterLaunch: [act("reviewing", "tail p1.out")], workerExit: 0, task: task("T", "running", [], [], ["abc12345"]) });
  assert.deepEqual(exited.filter((s) => s.done).map((s) => s.name), ["assigned", "investigation", "implementation", "testing", "review", "commit"]);
  const verified = stagesFor({ ...base, workerActions: [], afterLaunch: [], workerExit: 0, task: task("T", "verified", []) });
  assert.equal(verified.at(-1)?.done, true);
  assert.equal(verified.at(-1)?.evidence, "plan task T verified");
});

test("liveness distinguishes active, waiting, idle, stalled, disconnected and finished", () => {
  const now = 1_000_000_000;
  assert.equal(liveness({ processAlive: true, finished: false, lastEventMs: now - 10_000, nowMs: now }), "active");
  assert.equal(liveness({ processAlive: true, finished: false, lastEventMs: now - 200_000, nowMs: now, waitingOnChildren: true }), "waiting");
  assert.equal(liveness({ processAlive: true, finished: false, lastEventMs: now - 200_000, nowMs: now }), "idle");
  assert.equal(liveness({ processAlive: true, finished: false, lastEventMs: now - 20 * 60_000, nowMs: now }), "stalled");
  assert.equal(liveness({ processAlive: false, finished: false, lastEventMs: now, nowMs: now }), "disconnected");
  assert.equal(liveness({ processAlive: false, finished: true, lastEventMs: null, nowMs: now }), "finished");
});

test("missing or invalid event timestamps use launch age without changing stall thresholds", () => {
  const nowMs = 10_000_000;
  for (const lastEventMs of [null, NaN]) {
    for (const age of [21_000, 45_000, 65_000, 599_999, 600_000]) {
      assert.equal(liveness({ processAlive: true, finished: false, lastEventMs, nowMs, startedMs: nowMs - age }),
        age < 600_000 ? "initializing" : "stalled");
    }
  }
  assert.equal(liveness({ processAlive: true, finished: false, lastEventMs: nowMs - 90_000, nowMs }), "idle");
  assert.equal(liveness({ processAlive: true, finished: false, lastEventMs: nowMs - 600_000, nowMs }), "stalled");
});

test("brief helpers extract the goal and match it inside the worker prompt", () => {
  const brief = "# Brief\n\n## Goal\nImplement the canonical message contract for provider adapters.\n\n## Scope\nOnly src/x.\n";
  assert.equal(briefObjective(brief), "Implement the canonical message contract for provider adapters.");
  assert.equal(promptContainsBrief(`## Worker protocol\n...\nRepository: /r\n\n${brief}`, brief), true);
  assert.equal(promptContainsBrief("unrelated prompt", brief), false);
  assert.equal(promptContainsBrief("x", "short"), false, "too-short briefs never match");
});

// ---------------------------------------------------------------- assembler

function hermesDb(file: string, repo: string, startSec: number): void {
  const db = new DatabaseSync(file);
  db.exec(`CREATE TABLE sessions (id TEXT PRIMARY KEY, started_at REAL, ended_at REAL, model TEXT, model_config TEXT,
    input_tokens INTEGER, output_tokens INTEGER, cache_read_tokens INTEGER, reasoning_tokens INTEGER,
    api_call_count INTEGER, tool_call_count INTEGER, cwd TEXT, billing_provider TEXT);
    CREATE TABLE messages (id INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT, role TEXT, content TEXT, tool_calls TEXT, timestamp REAL);`);
  const cfg = JSON.stringify({ gateway_runtime: { provider: "opencode-go" } });
  const session = (id: string, ended: number | null, prompt: string, calls: [string, Record<string, unknown>][]): void => {
    db.prepare("INSERT INTO sessions VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)").run(id, startSec + 5, ended, "deepseek-v4.1-flash", cfg, 100, 20, 50, 3, 4, calls.length, repo, "opencode-go");
    db.prepare("INSERT INTO messages (session_id, role, content, timestamp) VALUES (?,?,?,?)").run(id, "user", prompt, startSec + 5);
    calls.forEach(([name, args], i) => {
      db.prepare("INSERT INTO messages (session_id, role, tool_calls, timestamp) VALUES (?,?,?,?)").run(
        id, "assistant", JSON.stringify([{ type: "function", function: { name, arguments: JSON.stringify(args) } }]), startSec + 10 + i);
    });
  };
  session("local-aaa", startSec + 60, "protocol\n\n## Goal\nWorker A goal text that is long enough to match.", [["read_file", { path: `${repo}/src/a.py` }], ["write_file", { path: `${repo}/src/a.py` }]]);
  session("local-ccc", null, `protocol\nRepository: ${repo}\n\n## Goal\nWorker C live goal text that is long enough to match the prompt.\n`, [["search_files", { pattern: "foo" }], ["patch", { path: `${repo}/src/c.py` }], ["todo", { todos: [{ content: "write tests", status: "pending" }] }]]);
  db.close();
}

test("buildActivity assembles parallel, finished, failed and interrupted agents from records only", (t) => {
  const root = mkdtempSync(join(tmpdir(), "force-activity-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const repo = join(root, "My Repo");
  const forceHome = join(root, "force");
  const hermes = join(root, "hermes");
  mkdirSync(join(repo, "docs/review/briefs"), { recursive: true });
  mkdirSync(join(repo, "docs/review/runs"), { recursive: true });
  mkdirSync(hermes, { recursive: true });
  mkdirSync(join(forceHome, "runs", "r1"), { recursive: true });
  const briefs: Record<string, string> = {
    a: "## Goal\nWorker A goal text that is long enough to match.\n",
    b: "## Goal\nWorker B exits non-zero after a failing change set.\n",
    c: "## Goal\nWorker C live goal text that is long enough to match the prompt.\n",
    d: "## Goal\nWorker D was interrupted and never wrote an EXIT marker.\n",
  };
  for (const [name, text] of Object.entries(briefs)) writeFileSync(join(repo, `docs/review/briefs/${name}.md`), text);
  writeFileSync(join(repo, "docs/review/runs/a.out"), "done\nsession_id: local-aaa\nEXIT=0\n");
  writeFileSync(join(repo, "docs/review/runs/b.out"), "boom\nEXIT=2\n");
  writeFileSync(join(repo, "docs/review/runs/d.out"), "partial output\n");
  const startSec = Math.floor(Date.now() / 1000) - 120;
  hermesDb(join(hermes, "state.db"), repo, startSec);
  const events = join(forceHome, "runs", "r1", "events.jsonl");
  const launch = (n: string): string => JSON.stringify({ type: "item.completed", item: { id: n, type: "command_execution", exit_code: 0,
    command: `/bin/zsh -lc 'DS_LANE=x /bin/bash "${forceHome}/runs/r1/plan-tools/worker/run-worker.sh" "${repo}/docs/review/briefs/${n}.md" "${repo}/docs/review/runs/${n}.out"'` } });
  writeFileSync(events, ["a", "b", "c", "d"].map(launch).join("\n") + "\n" +
    JSON.stringify({ type: "item.completed", item: { id: "z", type: "command_execution", command: "tail -3 docs/review/runs/a.out", exit_code: 0 } }) + "\n");

  const reg = openRegistry(join(forceHome, "force.db"));
  t.after(() => reg.close());
  const project = reg.upsertProject({ id: "p1", name: "proj", path: repo, state: "running", specHash: null });
  reg.insertRun({ id: "r1", projectId: "p1", orchestrator: "codex", promptKind: "start", sessionId: null, eventsPath: events,
    model: "gpt-6.2-sol", effort: "low", pid: 424242, startedAt: new Date((startSec - 10) * 1000).toISOString() });

  const runtimeFile = join(forceHome, "runs/r1/runtime.json");
  writeFileSync(runtimeFile, JSON.stringify({ workerEffort: "low" }));
  const liveRecord = { hermesEffort: "high", pid: 1234, repo, runId: "r1", executor: "x", brief: join(repo, "docs/review/briefs/c.md"), startedAt: new Date(startSec * 1000).toISOString() };
  const [activity] = buildActivity(reg, [project], {
    forceHome, hermesHome: hermes, redact: (s) => s,
    liveWorkers: () => [liveRecord],
    pidAlive: (pid) => pid === 424242,
  });
  assert.equal(activity.planIssue, "dream_build.md not readable");
  const byName = Object.fromEntries(activity.workers.map((w) => [w.name.split("· ")[1], w]));
  assert.deepEqual(Object.keys(byName).sort(), ["a", "b", "c", "d"]);

  assert.equal(byName.a.effort, "low");
  assert.equal(byName.a.effortSource, "configured");
  assert.equal(byName.c.configuredEffort, "low");
  assert.equal(byName.c.effort, "high");
  assert.equal(byName.c.effortSource, "hermes-argument");
  mkdirSync(join(forceHome, "runs/r1/plan-tools/runtime"), { recursive: true });
  writeFileSync(join(forceHome, "runs/r1/plan-tools/runtime/worker.ts"), 'const args = ["--reasoning", "medium"];');
  writeFileSync(runtimeFile, JSON.stringify({ laneProtocol: "domain-v1" }));
  const [historical] = buildActivity(reg, [project], {
    forceHome, hermesHome: hermes, redact: s => s,
    liveWorkers: () => [], pidAlive: () => false,
  });
  assert.equal(historical.workers.find(worker => worker.id.endsWith(":a"))?.effort, "medium");
  assert.equal(historical.workers.find(worker => worker.id.endsWith(":a"))?.effortSource, "configured");
  writeFileSync(runtimeFile, JSON.stringify({ workerEffort: "low" }));
  assert.equal(byName.a.sessionId, "local-aaa", "finished worker is linked via its .out session_id");
  assert.equal(byName.a.state, "awaiting_verification", "EXIT=0 alone is not completion");
  assert.equal(byName.a.liveness, "finished");
  assert.deepEqual(byName.a.stages?.filter((s) => s.done).map((s) => s.name), ["assigned", "investigation", "implementation", "review"]);

  assert.equal(byName.b.state, "failed");
  assert.equal(byName.b.exitCode, 2);
  assert.equal(byName.b.status, "worker exited 2");

  assert.equal(byName.c.sessionId, "local-ccc", "live worker is linked by its brief text in the first prompt");
  assert.notEqual(byName.c.liveness, "finished");
  assert.equal(byName.c.next, "write tests");
  assert.deepEqual(byName.c.files, ["src/c.py"]);

  assert.equal(byName.d.liveness, "disconnected", "no live process and no EXIT marker");
  assert.equal(byName.d.sessionId, null);

  const graph = interactions(activity);
  const messages = graph.filter(event => event.target !== null);
  assert.ok(messages.length > 0);
  assert.ok(messages.every(event => event.source === activity.orchestrator?.id || event.target === activity.orchestrator?.id));
  assert.ok(messages.some(event => event.kind === "delegation" && event.target === byName.c.id));
  assert.ok(messages.some(event => event.kind === "result" && event.source === byName.a.id));
  assert.ok(messages.some(event => event.kind === "failure" && event.source === byName.b.id));
  assert.ok(!messages.some(event => event.kind === "result" && event.source === byName.d.id));
  assert.equal(agentStatus(byName.a), "completed");
  assert.equal(agentStatus(byName.b), "failed");
  assert.equal(agentStatus(byName.c), "active");
  assert.equal(agentStatus(byName.d), "interrupted");
  // An additional live record is shown without gifting the new worker a communication edge.
  const fifth = { ...liveRecord, pid: 1235, brief: join(repo, "docs/review/briefs/e.md") };
  const [expanded] = buildActivity(reg, [project], {
    forceHome, hermesHome: hermes, redact: s => s, liveWorkers: () => [liveRecord, fifth], pidAlive: () => true,
  });
  const added = expanded.workers.find(worker => worker.id.endsWith(":e"))!;
  assert.equal(agentStatus(added), "active");
  assert.equal(expanded.workers.filter(worker => agentStatus(worker) === "active").length, 2);
  assert.ok(!interactions(expanded).some(event => event.target === added.id));

  assert.equal(added.liveness, "initializing");
  assert.equal(added.lastEventAt, null);

  const db = new DatabaseSync(join(hermes, "state.db"));
  db.prepare("UPDATE sessions SET started_at = ?, ended_at = ? WHERE id = 'local-aaa'")
    .run(startSec - 600, startSec - 500);
  const cases = [
    { name: "fresh", session: "local-ccc", body: "Fresh routed task body", wrapper: "rules\n\n## Task", oldFiles: "src/c.py" },
    { name: "resume", session: "local-aaa", body: "Resumed routed task body", wrapper: "## Next task · same domain and scope rules", oldFiles: "src/a.py" },
  ];
  const routed = cases.map(({ name, session, body, wrapper }) => {
    writeFileSync(join(repo, `docs/review/briefs/${name}.md`), `FORCE-Task: T-${name}\nFORCE-Domain: worker-domain\n\n${body}\n`);
    db.prepare("INSERT INTO messages (session_id, role, content, timestamp) VALUES (?, 'user', ?, ?)")
      .run(session, wrapper + "\n" + body, startSec + 75);
    return { ...liveRecord, brief: join(repo, `docs/review/briefs/${name}.md`), startedAt: new Date((startSec + 74) * 1000).toISOString() };
  });
  db.close();
  const [withRouted] = buildActivity(reg, [project], {
    forceHome, hermesHome: hermes, redact: s => s, liveWorkers: () => routed, pidAlive: () => true,
    nowMs: (startSec + 80) * 1000,
  });
  for (const { name, session, oldFiles } of cases) {
    const worker = withRouted.workers.find(worker => worker.id.endsWith(":" + name))!;
    assert.equal(worker.sessionId, session);
    assert.equal(worker.liveness, "active");
    assert.equal(worker.endedAt, null);
    assert.equal(worker.tokens?.input, 100);
    assert.equal(worker.lastEventAt, new Date((startSec + 75) * 1000).toISOString());
    assert.ok(!worker.files.includes(oldFiles), "previous turn's files must not leak into current task");
  }

  const p1 = { id: "P1", description: "First", state: "verified", dependsOn: [], tasks: [] };
  const p2 = { ...p1, id: "P2", dependsOn: ["P1"] };
  const phased = { ...activity, plan: { state: "active", phases: [p1, p2], currentPhase: null,
    tasksVerified: 0, tasksTotal: 0, requirementsCovered: 0, requirementsTotal: 0, blockers: [], ambiguities: [] } };
  const context = relationships(phased, [{ ...byName.a, phase: p1, files: ["shared"] }, { ...byName.c, phase: p2, files: ["shared"] }]);
  assert.deepEqual(context.map(edge => edge.reason), ["P2 depends on P1 in the current plan", "Shared observed files: shared"]);

  const orch = activity.orchestrator!;
  assert.equal(orch.liveness === "active" || orch.liveness === "waiting", true);
  assert.equal(orch.effortSource, "configured");
  assert.deepEqual(orch.childIds.length, 4);
  assert.equal(orch.lastCompleted?.kind, "reviewing");

  // The orchestrator process disappearing without a recorded end is "disconnected".
  utimesSync(events, new Date(), new Date());
  const [gone] = buildActivity(reg, [project], { forceHome, hermesHome: hermes, redact: (s) => s, liveWorkers: () => [], pidAlive: () => false });
  assert.equal(gone.orchestrator?.liveness, "disconnected");
  assert.equal(gone.orchestrator?.current, null, "a disconnected agent has no current action");
  assert.notEqual(gone.orchestrator?.lastCompleted, null);
  assert.match(gone.orchestrator?.status ?? "", /interrupted/);
});
