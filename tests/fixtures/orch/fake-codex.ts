/**
 * Stand-in for `codex exec ...` used by tests/launch.test.ts.
 * Ignores argv: it prints fixed JSONL and exits with FAKE_EXIT.
 */
import { appendFileSync } from "node:fs";
import { join } from "node:path";

const out = (value: unknown): void => {
  process.stdout.write(`${JSON.stringify(value)}\n`);
};

if (process.env.FAKE_RESUME_MISSING === "1" && process.env.FAKE_IS_RESUME === "1") {
  process.stderr.write("Error: thread/resume failed: no rollout found for thread id test-thread\n");
  process.exit(1);
}

const thread = process.env.FAKE_SESSION ?? "thread-fake-0001";
const secret = process.env.FAKE_SECRET ?? "";

out({ type: "thread.started", thread_id: thread });
out({ type: "item.completed", item: { type: "command_execution", command: `echo ${secret}` } });
if (process.env.FAKE_PERMISSION_DENIED === "1") {
  process.stdout.write('{"type":"error","message":"permission denied for tool shell"}\n');
} else {
  out({ type: "turn.completed" });
}
if (process.env.FAKE_STDERR === "1") {
  process.stderr.write(`fake stderr ${secret}\n`);
}

const progress = process.env.FAKE_PROGRESS;
if (progress === "complete") {
  appendFileSync(join(process.cwd(), "PROGRESS.md"), "\nP1 done COMPLETE\n");
} else if (progress === "blocked") {
  appendFileSync(join(process.cwd(), "PROGRESS.md"), "\nBLOCKED: needs a human decision\n");
}

const sleepMs = Number(process.env.FAKE_SLEEP ?? "0");
const exit = (): void => process.exit(Number(process.env.FAKE_EXIT ?? "0"));
if (sleepMs > 0) setTimeout(exit, sleepMs);
else exit();
