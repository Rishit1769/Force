import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildRedactor, redactJson } from "../src/core/redact.ts";

function withEnvFile(content: string, fn: (path: string) => void): void {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "force-redact-")));
  const file = join(root, ".env");
  try {
    writeFileSync(file, content);
    fn(file);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

test("buildRedactor redacts literals from secret files inside JSON text", () => {
  withEnvFile('OPENCODE_GO_API_KEY=abcdefgh12345\nSHORT=abc\nQUOTED="quotedvalue99"\n', (file) => {
    const r = buildRedactor([file]);
    const out = r('{"key":"abcdefgh12345","q":"quotedvalue99","s":"abc"}');
    assert.equal(out, '{"key":"[REDACTED]","q":"[REDACTED]","s":"abc"}');
  });
});

test("buildRedactor ignores missing files", () => {
  const r = buildRedactor(["/nonexistent/force/.env"]);
  assert.equal(r("plain text"), "plain text");
});

test("buildRedactor redacts key/value pairs and leaves the key", () => {
  const r = buildRedactor([]);
  assert.equal(r('api_key = "0123456789ab"'), 'api_key = "[REDACTED]"');
  assert.equal(r("password: hunter2hunter2"), "password: [REDACTED]");
  assert.equal(r("authorization=abcdef123456"), "authorization=[REDACTED]");
});

test("buildRedactor redacts known token shapes", () => {
  const r = buildRedactor([]);
  const cases = [
    "sk-abcdefghijklmnop123456",
    "ghp_abcdefghijklmnopqrstuvwx",
    "github_pat_abcdefghijklmnopqrstuvwxyz",
    "xoxb-1234567890-abcdefghij",
    "Bearer abcdefghijklmnop.qrst",
    "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0In0.abcdefghijk",
  ];
  for (const raw of cases) {
    const out = r(`before ${raw} after`);
    assert.equal(out, "before [REDACTED] after", `failed for ${raw.slice(0, 12)}...`);
  }
});

test("buildRedactor leaves normal text unchanged", () => {
  const r = buildRedactor([]);
  const text = "The tests passed in 4.2s; no token here, just prose.";
  assert.equal(r(text), text);
});

test("redactJson deep-maps strings", () => {
  const r = buildRedactor([]);
  const input = {
    a: "sk-abcdefghijklmnop123456",
    nested: { b: ["plain", "ghp_abcdefghijklmnopqrstuvwx"] },
    n: 42,
    t: true,
    z: null,
  };
  assert.deepEqual(redactJson(input, r), {
    a: "[REDACTED]",
    nested: { b: ["plain", "[REDACTED]"] },
    n: 42,
    t: true,
    z: null,
  });
});

test("a task lock name is not mistaken for an sk- secret key", () => {
  const redact = buildRedactor([]);
  assert.equal(redact("task-9f86d081884c7d659a2f lease"), "task-9f86d081884c7d659a2f lease");
  for (const text of ["sk-abcdefghijklmnop1234", "KEY_sk-abcdefghijklmnop1234", "\"sk-abcdefghijklmnop1234\""]) {
    assert.ok(!redact(text).includes("abcdefghijklmnop"), text);
  }
});
