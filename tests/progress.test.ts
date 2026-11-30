import { test } from "node:test";
import assert from "node:assert/strict";
import { describeEvent, summarizeCommand } from "../src/cli/progress.ts";

const PYTEST_FAILURE = [
  "============================= test session starts ==============================",
  "platform linux -- Python 3.12.3, pytest-8.2.0, pluggy-1.5.0",
  "rootdir: /repo",
  "collected 3 items",
  "",
  "tests/test_progress.py ..F                                               [100%]",
  "",
  "=================================== FAILURES ===================================",
  "_________________________________ test_describe ________________________________",
  "",
  "    def test_describe():",
  ">       assert describe_event({}) == 'x'",
  "E       AssertionError: assert None == 'x'",
  "",
  "tests/test_progress.py:12: AssertionError",
  "=========================== short test summary info ============================",
  "FAILED tests/test_progress.py::test_describe - AssertionError: assert None == 'x'",
  "========================= 1 failed, 2 passed in 0.12s ==========================",
].join("\n");

test("codex completed command shows pytest failure, exit code and output tail", () => {
  const out = describeEvent({
    type: "item.completed",
    item: {
      id: "item_1",
      type: "command_execution",
      command: "pytest -q",
      aggregated_output: PYTEST_FAILURE,
      exit_code: 1,
      status: "failed",
    },
  });
  assert.ok(out !== null);
  assert.ok(out.startsWith("failed (exit 1) test: pytest -q"), out);
  assert.ok(out.includes("AssertionError"), out);
  assert.ok(out.includes("1 failed, 2 passed in 0.12s"), out);
  assert.ok(!out.includes("command_execution"), out);
  assert.ok(out.length < 1400, `length ${out.length}`);
});

test("codex worker launcher shows start and completion with worker output", () => {
  const started = describeEvent({
    type: "item.started",
    item: {
      id: "item_2",
      type: "command_execution",
      command:
        "/Users/dev/.force/runs/run-9/run-worker.sh /repo/docs/review/runs/01-progress.md /repo/docs/review/runs/01-progress.out",
    },
  });
  assert.equal(started, "start worker: run-worker.sh 01-progress.md 01-progress.out");

  const completed = describeEvent({
    type: "item.completed",
    item: {
      id: "item_2",
      type: "command_execution",
      command: "/repo/docs/review/runs/run-ds.sh /repo/docs/review/runs/02-api.md /repo/docs/review/runs/02-api.out",
      aggregated_output: "worker: edited src/api.ts\nchecks: 12 passed\n",
      exit_code: 0,
      status: "completed",
    },
  });
  assert.ok(completed !== null);
  assert.ok(completed.startsWith("done (exit 0) worker: run-ds.sh 02-api.md 02-api.out"), completed);
  assert.ok(completed.includes("worker: edited src/api.ts"), completed);
});

test("codex git commit shows the commit message and summary output", () => {
  const out = describeEvent({
    type: "item.completed",
    item: {
      id: "item_3",
      type: "command_execution",
      command: 'git add -A && git commit -m "progress: describe Claude and Codex events"',
      aggregated_output:
        "[main 3f2a1bc] progress: describe Claude and Codex events\n 2 files changed, 260 insertions(+)\n",
      exit_code: 0,
      status: "completed",
    },
  });
  assert.ok(out !== null);
  assert.ok(out.startsWith("done (exit 0) commit: progress: describe Claude and Codex events"), out);
  assert.ok(out.includes("[main 3f2a1bc]"), out);
  assert.ok(out.includes("2 files changed, 260 insertions(+)"), out);
});

test("codex agent_message and reasoning return their actual text", () => {
  const message = describeEvent({
    type: "item.completed",
    item: {
      id: "item_4",
      type: "agent_message",
      text: "Implemented the progress formatter.\n\nNext: run the scoped suite.",
    },
  });
  assert.equal(message, "Implemented the progress formatter.\n\nNext: run the scoped suite.");

  const reasoning = describeEvent({
    type: "item.completed",
    item: {
      id: "item_5",
      type: "reasoning",
      text: "Checked both JSONL dialects before formatting.",
    },
  });
  assert.equal(reasoning, "Checked both JSONL dialects before formatting.");
});

test("claude assistant text and Bash tool use are summarised", () => {
  const out = describeEvent({
    type: "assistant",
    message: {
      id: "msg_1",
      type: "message",
      role: "assistant",
      content: [
        { type: "text", text: "I'll run the scoped tests." },
        {
          type: "tool_use",
          id: "toolu_1",
          name: "Bash",
          input: { command: "node --no-warnings --test tests/progress.test.ts", description: "Run tests" },
        },
      ],
    },
  });
  assert.equal(
    out,
    "I'll run the scoped tests.\ntest: node --no-warnings --test tests/progress.test.ts",
  );
});

test("claude worker tool use is labelled, not dumped as JSON", () => {
  const out = describeEvent({
    type: "assistant",
    message: {
      role: "assistant",
      content: [
        {
          type: "tool_use",
          name: "Bash",
          input: {
            command:
              "/repo/docs/review/runs/run-worker.sh /repo/docs/review/runs/03-docs.md /repo/docs/review/runs/03-docs.out",
          },
        },
      ],
    },
  });
  assert.equal(out, "worker: run-worker.sh 03-docs.md 03-docs.out");
  assert.ok(!out?.includes("tool_use"), out ?? "");
});

test("claude result shows the actual result or failure text", () => {
  const success = describeEvent({
    type: "result",
    subtype: "success",
    is_error: false,
    duration_ms: 1234,
    num_turns: 3,
    result: "All 3 checks passed.",
  });
  assert.equal(success, "result: All 3 checks passed.");

  const failed = describeEvent({
    type: "result",
    subtype: "error_max_turns",
    is_error: true,
    result: "Reached max turns before finishing the plan.",
  });
  assert.equal(failed, "error: Reached max turns before finishing the plan.");
});

test("error and turn.failed events surface the real failure message", () => {
  assert.equal(
    describeEvent({ type: "error", error: { type: "rate_limit_error", message: "rate limit exceeded, retry later" } }),
    "error: rate limit exceeded, retry later",
  );
  assert.equal(
    describeEvent({ type: "error", message: "stream disconnected before completion" }),
    "error: stream disconnected before completion",
  );
  assert.equal(
    describeEvent({ type: "turn.failed", error: { message: "model stopped: context window" } }),
    "failed: model stopped: context window",
  );
});

test("thread.started reports the session id", () => {
  assert.equal(describeEvent({ type: "thread.started", thread_id: "0192abc4-8f11-7d2a" }), "session 0192abc4-8f11-7d2a");
});

test("unknown and noisy events return null", () => {
  const events: Record<string, unknown>[] = [
    { type: "ping" },
    { type: "content_block_delta", delta: { type: "text_delta", text: "x" } },
    { type: "item.updated", item: { type: "command_execution", command: "ls -la" } },
    { type: "turn.completed", usage: { input_tokens: 10, output_tokens: 5 } },
    { type: "item.completed", item: { id: "item_6", type: "todo_list", items: [] } },
    { type: "message_start", message: { role: "assistant" } },
  ];
  for (const event of events) assert.equal(describeEvent(event), null, JSON.stringify(event));
});

test("command output is capped to a 1000-char tail and preserves the end", () => {
  const lines = Array.from({ length: 400 }, (_, index) => `collected test ${index} ... ok`);
  lines.push("FINAL: 1 failed, 2 passed in 12.34s");
  const out = describeEvent({
    type: "item.completed",
    item: {
      type: "command_execution",
      command: "pytest",
      aggregated_output: lines.join("\n"),
      exit_code: 1,
    },
  });
  assert.ok(out !== null);
  assert.ok(out.length < 1400, `length ${out.length}`);
  assert.ok(out.includes("FINAL: 1 failed, 2 passed"), out);
  assert.ok(!out.includes("collected test 0 "), "head of output should be dropped");
  assert.ok(out.startsWith("failed (exit 1) test: pytest"), out);
});

test("completed non-test commands do not echo noisy output on success", () => {
  const out = describeEvent({
    type: "item.completed",
    item: {
      type: "command_execution",
      command: "ls -la",
      aggregated_output: "src\ntests\npackage.json\n",
      exit_code: 0,
    },
  });
  assert.equal(out, "done (exit 0) run: ls -la");
});

test("failed non-test commands still show their error output", () => {
  const out = describeEvent({
    type: "item.completed",
    item: {
      type: "command_execution",
      command: "cat missing.txt",
      aggregated_output: "cat: missing.txt: No such file or directory\n",
      exit_code: 1,
    },
  });
  assert.ok(out !== null);
  assert.ok(out.startsWith("failed (exit 1) run: cat missing.txt"), out);
  assert.ok(out.includes("No such file or directory"), out);
});

test("structured event payloads and env prefixes are not exposed", () => {
  const message = describeEvent({
    type: "item.completed",
    item: {
      type: "agent_message",
      text: "Done.",
      env: { OPENCODE_GO_API_KEY: "sk-secret-value" },
      credentials: { password: "hunter2" },
    },
  });
  assert.equal(message, "Done.");

  assert.equal(
    describeEvent({ type: "session.configured", env: { OPENCODE_GO_API_KEY: "sk-secret-value" } }),
    null,
  );

  const command = describeEvent({
    type: "item.completed",
    item: {
      type: "command_execution",
      command: "OPENCODE_GO_API_KEY=sk-secret-value pnpm test",
      aggregated_output: "",
      exit_code: 0,
    },
  });
  assert.equal(command, "done (exit 0) test: pnpm test");
});

test("summarizeCommand classifies launchers, tests, commits and checks", () => {
  assert.equal(summarizeCommand("/opt/force/bin/ds /tmp/brief.md /tmp/out.md").kind, "worker");
  assert.equal(summarizeCommand("pnpm run test:unit").kind, "test");
  assert.equal(summarizeCommand("cargo test --all").kind, "test");
  assert.equal(summarizeCommand('git commit -m "fix parser"').kind, "commit");
  assert.equal(summarizeCommand("pnpm typecheck").kind, "check");
  assert.equal(summarizeCommand("git diff --stat").kind, "git");
  assert.equal(summarizeCommand("make build").kind, "run");
});
