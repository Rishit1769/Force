/**
 * Stand-in for `claude -p ...` used by tests/launch.test.ts.
 * Ignores argv: it prints fixed stream-json and exits with FAKE_EXIT.
 */
import { appendFileSync, readFileSync } from "node:fs";
import { join } from "node:path";

const out = (value: unknown): void => {
  process.stdout.write(`${JSON.stringify(value)}\n`);
};

const session = process.env.FAKE_SESSION ?? "session-fake-0001";
const secret = process.env.FAKE_SECRET ?? "";
if (process.env.FAKE_ECHO_PROMPT === "1") {
  const prompt = readFileSync(0, "utf8");
  out({ type: "prompt.received", recovery: prompt.includes("Resuming after") });
}


out({ type: "system", subtype: "init", session_id: session });
out({
  type: "assistant",
  message: {
    content: [{ type: "tool_use", name: "Bash", input: { command: `echo ${secret}` } }],
  },
});
if (process.env.FAKE_PERMISSION_DENIED === "1") {
  out({ type: "result", subtype: "error", permission_denials: [{ tool_name: "Write" }] });
} else {
  out({ type: "result", subtype: "success" });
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
