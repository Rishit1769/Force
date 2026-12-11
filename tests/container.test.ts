import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { request } from "node:http";
import { fileURLToPath } from "node:url";
import { mkdtempSync, realpathSync, renameSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runInContainer, wantsContainer, type DockerClient } from "../src/cli/container.ts";
import type { CliIo } from "../src/cli/init.ts";

interface Fake extends DockerClient { runs: { args: string[]; env: NodeJS.ProcessEnv }[]; removed: string[] }

function fakeDocker(over: Partial<Record<"info" | "image" | "ps", { status: number | null; stdout: string }>> = {}): Fake {
  const fake: Fake = {
    runs: [], removed: [],
    query(args) {
      if (args[0] === "rm") fake.removed.push(args[2]);
      return over[args[0] as "info"] ?? { status: 0, stdout: "" };
    },
    async attach(args, env) { fake.runs.push({ args, env }); return 0; },
  };
  return fake;
}

async function inRepo(fn: (ctx: { repo: string; home: string; io: CliIo; err: string[] }) => Promise<void>): Promise<void> {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "force-ct-home-")));
  const repo = realpathSync(mkdtempSync(join(tmpdir(), "force-ct-repo-")));
  execFileSync("git", ["init", "-q", repo]);
  const previous = process.env.FORCE_HOME;
  process.env.FORCE_HOME = home;
  const err: string[] = [];
  const io: CliIo = {
    stdout: { write: () => true }, stderr: { write: (text: string) => { err.push(text); return true; } },
    stdinIsTTY: false, stdoutIsTTY: false, readLine: async () => "", cwd: repo,
    env: { PATH: process.env.PATH, HOME: process.env.HOME, ANTHROPIC_API_KEY: "invented-key-value",
      OPENAI_API_KEY: "invented-other-key", GITHUB_TOKEN: "invented-token-value" },
  };
  try {
    await fn({ repo, home, io, err });
  } finally {
    if (previous === undefined) delete process.env.FORCE_HOME;
    else process.env.FORCE_HOME = previous;
    rmSync(home, { recursive: true, force: true });
    rmSync(repo, { recursive: true, force: true });
  }
}

test("container mode is chosen only explicitly", () => {
  assert.equal(wantsContainer([], {}), false);
  assert.equal(wantsContainer(["--container"], {}), true);
  assert.equal(wantsContainer([], { FORCE_EXECUTION_MODE: "container" }), true);
  assert.equal(wantsContainer(["--container"], { FORCE_CONTAINER: "1" }), false);
});

test("the container is unprivileged, limited and sees only the repository and its state", () => inRepo(async ({ repo, home, io }) => {
  const client = fakeDocker();
  io.env.FORCE_ENV_FORWARD = "HOME,PATH,FORCE_HOME,DEPLOY_TARGET";
  io.env.DEPLOY_TARGET = "staging";
  assert.equal(await runInContainer("claude", ["--container", "--fresh"], io, client), 0);
  const { args, env } = client.runs[0];
  const value = (flag: string) => args[args.indexOf(flag) + 1];
  assert.equal(value("--cap-drop"), "ALL");
  assert.equal(value("--security-opt"), "no-new-privileges");
  assert.notEqual(value("--user").split(":")[0], "0");
  assert.equal(value("--memory"), "4g");
  assert.equal(value("--pids-limit"), "512");
  assert.ok(args.includes("--read-only") && args.includes("--init") && args.includes("--rm"));
  assert.ok(!args.includes("--privileged") && !args.some(arg => arg.includes("docker.sock")));
  const mounts = args.filter((_, i) => args[i - 1] === "--mount");
  const sources = mounts.map(mount => /source=([^,]+)/.exec(mount)![1]);
  assert.ok(sources.every(source => source.startsWith(repo) || source.startsWith(join(home, "containers"))));
  assert.ok(mounts.filter(mount => mount.endsWith(",readonly")).length === 2);
  assert.ok(mounts.some(mount => mount.endsWith("target=/workspace/.git")), ".git must be its own mount point");
  // Only the orchestrator's own credential, and by name so the value stays off the argv.
  assert.ok(args.includes("ANTHROPIC_API_KEY"));
  assert.ok(!args.includes("OPENAI_API_KEY") && !args.includes("GITHUB_TOKEN"));
  assert.ok(!args.join(" ").includes("invented"));
  assert.equal(env.ANTHROPIC_API_KEY, "invented-key-value");
  assert.equal(env.GITHUB_TOKEN, undefined);
  assert.ok(args.includes("DEPLOY_TARGET") && args.includes("HOME=/state/home"));
  assert.ok(!args.includes("HOME") && !args.includes("PATH") && !args.includes("FORCE_HOME"));
  assert.deepEqual(args.slice(-3), ["force", "claude", "--fresh"]);
  assert.equal(client.removed.length, 1);
}));

test("container problems are reported and nothing runs", () => inRepo(async ({ repo, io, err }) => {
  const cases: [Fake, RegExp][] = [
    [fakeDocker({ info: { status: null, stdout: "" } }), /not found/],
    [fakeDocker({ info: { status: 1, stdout: "" } }), /running Docker engine/],
    [fakeDocker({ image: { status: 1, stdout: "" } }), /force container build/],
    [fakeDocker({ ps: { status: 0, stdout: "abc123\n" } }), /already exists/],
  ];
  for (const [client, message] of cases) {
    err.length = 0;
    assert.equal(await runInContainer("codex", ["--container"], io, client), 3);
    assert.match(err.join(""), message);
    assert.equal(client.runs.length, 0);
  }
  const linked = repo + "-linked";
  execFileSync("git", ["-C", repo, "-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-qm", "x", "--allow-empty"]);
  execFileSync("git", ["-C", repo, "worktree", "add", "-q", linked]);
  try {
    err.length = 0;
    const client = fakeDocker();
    assert.equal(await runInContainer("status", ["--container"], { ...io, cwd: linked }, client), 3);
    assert.match(err.join(""), /linked worktrees/);
    assert.equal(client.runs.length, 0);
  } finally {
    rmSync(linked, { recursive: true, force: true });
  }
}));

test("a run that replaces Git hooks or config is reported", () => inRepo(async ({ repo, io, err }) => {
  const client = fakeDocker();
  client.attach = async () => {
    renameSync(join(repo, ".git"), join(repo, ".git-moved"));
    mkdirSync(join(repo, ".git", "hooks"), { recursive: true });
    writeFileSync(join(repo, ".git", "hooks", "pre-commit"), "planted");
    return 0;
  };
  assert.equal(await runInContainer("claude", ["--container"], io, client), 3);
  assert.match(err.join(""), /Inspect them before running any Git command/);
}));

test("the provider policy isolates the agent behind an allowlisting proxy and cleans up", () => inRepo(async ({ home, io }) => {
  writeFileSync(join(home, "config.json"), JSON.stringify({ container: { network: "provider", allowHosts: ["registry.npmjs.org"] } }));
  const client = fakeDocker();
  const queries: string[][] = [];
  const query = client.query;
  client.query = (args, env) => { queries.push(args); return query(args, env); };
  assert.equal(await runInContainer("claude", ["--container"], io, client), 0);
  const create = queries.find(args => args[0] === "network" && args[1] === "create")!;
  assert.ok(create.includes("--internal"));
  const proxy = queries.find(args => args[0] === "run")!;
  assert.ok(proxy.includes("FORCE_EGRESS_ALLOW=api.anthropic.com,registry.npmjs.org"));
  const { args } = client.runs[0];
  assert.equal(args[args.indexOf("--network") + 1], create.at(-1));
  assert.ok(args.includes("HTTPS_PROXY=http://force-egress:8080"));
  assert.equal(queries.filter(q => q[0] === "network" && q[1] === "rm").length, 2);
  client.runs.length = 0;
  assert.equal(await runInContainer("status", ["--container"], io, client), 0);
  assert.equal(client.runs[0].args[client.runs[0].args.indexOf("--network") + 1], "none");
}));

test("the egress proxy tunnels only allowed hosts on port 443", async () => {
  const proxy = spawn(process.execPath, [fileURLToPath(new URL("../runtime/container/egress-proxy.js", import.meta.url))], {
    env: { FORCE_EGRESS_ALLOW: "allowed.invalid", FORCE_EGRESS_PORT: "0", FORCE_EGRESS_HOST: "127.0.0.1" },
  });
  try {
    const port = await new Promise<number>(resolve => proxy.stdout.once("data", data => resolve(Number(String(data).split(" ")[1]))));
    const status = (target: string) => new Promise<number>((resolve, reject) => {
      const req = request({ host: "127.0.0.1", port, method: "CONNECT", path: target });
      req.on("connect", (response, socket) => { socket.destroy(); resolve(response.statusCode!); });
      req.on("error", reject);
      req.end();
    });
    for (const target of ["example.com:443", "allowed.invalid:22", "127.0.0.1:443", "sub.allowed.invalid:443"]) {
      assert.equal(await status(target), 403, target);
    }
    // Allowed but unresolvable: the proxy tries and reports the upstream failure.
    assert.equal(await status("allowed.invalid:443"), 502);
  } finally {
    proxy.kill();
  }
});
