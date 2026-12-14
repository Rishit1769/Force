import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { executionMode, loadConfig } from "../src/core/config.ts";
import { filterEnv, secretValues } from "../src/core/env.ts";
import { buildRedactor } from "../src/core/redact.ts";
import { cmdModes } from "../src/cli/modes.ts";
import { logRedactor } from "../src/core/collectors/logs.ts";

function withHome(fn: (home: string) => unknown): void | Promise<void> {
  const home = mkdtempSync(join(tmpdir(), "force-config-"));
  const previous = process.env.FORCE_HOME;
  process.env.FORCE_HOME = home;
  const restore = () => {
    if (previous === undefined) delete process.env.FORCE_HOME;
    else process.env.FORCE_HOME = previous;
    rmSync(home, { recursive: true, force: true });
  };
  let result: unknown;
  try {
    result = fn(home);
  } finally {
    if (!(result instanceof Promise)) restore();
  }
  if (result instanceof Promise) return result.then(() => undefined).finally(restore);
}

test("a new user gets checked mode, no web tools and nothing forwarded", () => withHome(() => {
  const config = loadConfig({});
  assert.equal(executionMode([], {}, config), "checked");
  assert.equal(config.webTools, false);
  assert.deepEqual(config.forward, []);
}));

test("execution mode precedence is flag, environment, config, default", () => withHome(home => {
  writeFileSync(join(home, "config.json"), JSON.stringify({ execution: { mode: "unattended" } }));
  const config = loadConfig({});
  assert.equal(executionMode([], {}, config), "unattended");
  assert.equal(executionMode([], { FORCE_EXECUTION_MODE: "container" }, config), "container");
  assert.equal(executionMode(["--checked"], { FORCE_EXECUTION_MODE: "container" }, config), "checked");
  assert.throws(() => executionMode(["--checked", "--unattended"], {}, config), /only one/);
  assert.throws(() => executionMode([], { FORCE_EXECUTION_MODE: "yolo" }, config), /must be one of/);
}));

test("invalid configuration is refused instead of ignored", () => withHome(home => {
  for (const bad of ["{", '{"executon":{}}', '{"execution":{"mode":"fast"}}', '{"workers":{"webTools":"yes"}}',
    '{"env":{"forward":["A=B"]}}', '{"container":{"network":"host"}}', '{"container":{"memory":"lots"}}',
    '{"mcp":{"server":{}}}', '{"mcp":{"servers":{"bad name":{"command":"x"}}}}',
    '{"mcp":{"servers":{"e":{"args":["x"]}}}}', '{"mcp":{"servers":{"e":{"command":"x","args":"y"}}}}',
    '{"mcp":{"servers":{"e":{"command":"x","url":"y"}}}}']) {
    writeFileSync(join(home, "config.json"), bad);
    assert.throws(() => loadConfig({}), Error, bad);
  }
}));

test("mcp.servers parses with args defaulting to an empty list", () => withHome(home => {
  writeFileSync(join(home, "config.json"), JSON.stringify({
    mcp: { servers: { executor: { command: "executor", args: ["mcp"] }, bare: { command: "tool" } } },
  }));
  const config = loadConfig({});
  assert.deepEqual(config.mcpServers, {
    executor: { command: "executor", args: ["mcp"] },
    bare: { command: "tool", args: [] },
  });
}));

test("each process gets only its own provider credentials", () => {
  const source = { PATH: "/bin", HOME: "/h", LC_ALL: "C", ANTHROPIC_API_KEY: "a", OPENAI_API_KEY: "o",
    OPENCODE_GO_API_KEY: "g", AWS_SECRET_ACCESS_KEY: "s", GITHUB_TOKEN: "t", SSH_AUTH_SOCK: "/s", DATABASE_URL: "d" };
  const names = (role: Parameters<typeof filterEnv>[1], forward?: string[]) => Object.keys(filterEnv(source, role, forward)).sort();
  assert.deepEqual(names("claude"), ["ANTHROPIC_API_KEY", "HOME", "LC_ALL", "PATH"]);
  assert.deepEqual(names("codex"), ["HOME", "LC_ALL", "OPENAI_API_KEY", "PATH"]);
  assert.deepEqual(names("worker"), ["HOME", "LC_ALL", "OPENCODE_GO_API_KEY", "PATH"]);
  assert.deepEqual(names("check"), ["HOME", "LC_ALL", "PATH"]);
  assert.deepEqual(names("check", ["DATABASE_URL"]), ["DATABASE_URL", "HOME", "LC_ALL", "PATH"]);
});

test("credential and forwarded values are redacted from logs", () => {
  const env = { ANTHROPIC_API_KEY: "invented-anthropic-value", DEPLOY_TARGET: "invented-forwarded-value",
    DATABASE_URL: "postgres://user:invented-pass@db/x", SSH_AUTH_SOCK: "/private/tmp/agent.sock", PATH: "/usr/local/bin" };
  const redact = buildRedactor([], secretValues(env, ["DEPLOY_TARGET"]));
  const out = redact(Object.values(env).join(" "));
  assert.ok(!out.includes("invented"));
  assert.ok(out.includes("/private/tmp/agent.sock") && out.includes("/usr/local/bin"));
});

test("the dashboard log redactor covers credentials from its own environment", () => withHome(home => {
  process.env.FORCE_TEST_API_TOKEN = "invented-dashboard-token";
  try {
    assert.equal(logRedactor(home)("saw invented-dashboard-token"), "saw [REDACTED]");
  } finally {
    delete process.env.FORCE_TEST_API_TOKEN;
  }
}));

test("force modes explains every mode and reports the current settings", () => withHome(async home => {
  writeFileSync(join(home, "config.json"), JSON.stringify({
    execution: { mode: "unattended" },
    mcp: { servers: { executor: { command: "executor", args: ["mcp"] } } },
  }));
  let out = "";
  const io = { stdout: { write: (text: string) => { out += text; return true; } }, stderr: { write: () => true },
    stdinIsTTY: false, stdoutIsTTY: false, readLine: async () => "", env: {}, cwd: home };
  assert.equal(await cmdModes([], io), 0);
  for (const text of ["checked", "unattended", "container", "not supported", "SSH keys", "unattended (config.json)", "web tools:  off",
    "mcp servers:       executor"]) {
    assert.ok(out.includes(text), text);
  }
}));

test("the dashboard log redactor honours forwarded names from the configuration", () => withHome(home => {
  writeFileSync(join(home, "config.json"), JSON.stringify({ env: { forward: ["FORCE_TEST_TARGET"] } }));
  process.env.FORCE_TEST_TARGET = "invented-forwarded-target";
  try {
    assert.equal(logRedactor(home)("to invented-forwarded-target"), "to [REDACTED]");
  } finally {
    delete process.env.FORCE_TEST_TARGET;
  }
}));
