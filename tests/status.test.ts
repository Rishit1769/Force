import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { appendFileSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { cmdInit, type CliIo } from "../src/cli/init.ts";
import { cmdStatus } from "../src/cli/status.ts";
import { readSpec } from "../src/core/spec.ts";

function makeIo(cwd: string): { io: CliIo; out: () => string } {
  const out: string[] = [];
  const io: CliIo = {
    stdout: { write: (chunk: string) => { out.push(chunk); return true; } },
    stderr: { write: () => true },
    stdinIsTTY: false,
    stdoutIsTTY: false,
    readLine: async () => "",
    env: {},
    cwd,
  };
  return { io, out: () => out.join("") };
}

function writeSpec(repo: string, status: string): void {
  writeFileSync(
    join(repo, "dream_build.md"),
    `# Demo build\n\n**Status:** ${status}\n\n## 12. Phases\n| Phase | Goal |\n|---|---|\n| P1 | core |\n`,
  );
}

function setup(t: { after: (fn: () => void) => void }) {
  const previous = process.env.FORCE_HOME;
  const home = realpathSync(mkdtempSync(join(tmpdir(), "force-home-")));
  const repo = realpathSync(mkdtempSync(join(tmpdir(), "force-repo-")));
  const plain = realpathSync(mkdtempSync(join(tmpdir(), "force-plain-")));
  execFileSync("git", ["init", "-q", repo], { stdio: "ignore" });
  process.env.FORCE_HOME = home;
  t.after(() => {
    if (previous === undefined) delete process.env.FORCE_HOME;
    else process.env.FORCE_HOME = previous;
    rmSync(home, { recursive: true, force: true });
    rmSync(repo, { recursive: true, force: true });
    rmSync(plain, { recursive: true, force: true });
  });
  return { home, repo, plain };
}

async function status(cwd: string, args: string[] = []): Promise<{ code: number; out: string }> {
  const fake = makeIo(cwd);
  const code = await cmdStatus(args, fake.io);
  return { code, out: fake.out() };
}

test("status inside a registered repo prints the block", async (t) => {
  const { repo } = setup(t);
  writeSpec(repo, "DRAFT");
  const initIo = makeIo(repo);
  assert.equal(await cmdInit([], initIo.io), 0);

  const spec = readSpec(repo);
  assert.ok(spec !== null);
  const result = await status(repo);
  assert.equal(result.code, 0);
  assert.match(result.out, new RegExp(`^${basename(repo)}  awaiting_approval\\n`));
  assert.match(result.out, new RegExp(`path:      ${repo}\\n`));
  assert.match(result.out, new RegExp(`spec:      ${spec.hash.slice(0, 12)} \\(ok\\)   approved: no`));
  assert.match(result.out, /lock:      none/);
  assert.match(result.out, /phase:     -/);
  assert.match(result.out, /last run:  -/);
});

test("status reads the last DONE phase from PROGRESS.md", async (t) => {
  const { repo } = setup(t);
  writeSpec(repo, "DRAFT");
  assert.equal(await cmdInit([], makeIo(repo).io), 0);
  appendFileSync(join(repo, "PROGRESS.md"), "| P1 | DONE | b1 | w1 | yes |\n| P2 | WIP | b2 | - | - |\n| P3 | DONE | b3 | w3 | yes |\n");

  const result = await status(repo);
  assert.match(result.out, /phase:     P3/);
});

test("status reads a phase id from a PROGRESS row with a description", async (t) => {
  const { repo } = setup(t);
  writeSpec(repo, "DRAFT");
  assert.equal(await cmdInit([], makeIo(repo).io), 0);
  appendFileSync(join(repo, "PROGRESS.md"), "| P2 scaffold | DONE | b2 | w2 | yes |\n");

  const result = await status(repo);
  assert.match(result.out, /phase:     P2/);
});

test("status --json inside a repo is one object", async (t) => {
  const { repo } = setup(t);
  writeSpec(repo, "DRAFT");
  assert.equal(await cmdInit([], makeIo(repo).io), 0);

  const spec = readSpec(repo);
  assert.ok(spec !== null);
  const result = await status(repo, ["--json"]);
  const parsed = JSON.parse(result.out) as {
    name: string;
    state: string;
    path: string;
    spec: { hash: string; status: string; approved: boolean };
    lock: unknown;
    phase: string;
    lastRun: unknown;
  };
  assert.equal(parsed.name, basename(repo));
  assert.equal(parsed.state, "awaiting_approval");
  assert.equal(parsed.path, repo);
  assert.equal(parsed.spec.hash, spec.hash.slice(0, 12));
  assert.equal(parsed.spec.status, "ok");
  assert.equal(parsed.spec.approved, false);
  assert.equal(parsed.lock, null);
  assert.equal(parsed.phase, "-");
  assert.equal(parsed.lastRun, null);
});

test("status outside a repo lists projects one per line", async (t) => {
  const { repo, plain } = setup(t);
  writeSpec(repo, "DRAFT");
  assert.equal(await cmdInit([], makeIo(repo).io), 0);

  const result = await status(plain);
  assert.equal(result.code, 0);
  assert.equal(result.out, `${basename(repo)}  awaiting_approval  ${repo}\n`);

  const json = await status(plain, ["--json"]);
  const parsed = JSON.parse(json.out) as { name: string; state: string; path: string }[];
  assert.deepEqual(parsed, [{ name: basename(repo), state: "awaiting_approval", path: repo }]);
});

test("status with an empty registry says nothing is registered", async (t) => {
  const { plain } = setup(t);
  const result = await status(plain);
  assert.equal(result.code, 0);
  assert.equal(result.out, "No projects registered.\n");

  const json = await status(plain, ["--json"]);
  assert.deepEqual(JSON.parse(json.out), []);
});

test("status reports a changed spec after the file is edited", async (t) => {
  const { repo } = setup(t);
  writeSpec(repo, "DRAFT");
  assert.equal(await cmdInit([], makeIo(repo).io), 0);
  appendFileSync(join(repo, "dream_build.md"), "\nedited\n");

  const result = await status(repo);
  assert.match(result.out, /\(changed\)/);
  const hashNow = readSpec(repo)?.hash ?? "";
  assert.match(result.out, new RegExp(`spec:      ${hashNow.slice(0, 12)} \\(changed\\)`));
});

test("status never creates the registry when it is missing", async (t) => {
  const { plain } = setup(t);
  const result = await status(plain);
  assert.equal(result.code, 0);
  assert.equal(result.out, "No projects registered.\n");
  assert.throws(() => readFileSync(join(process.env.FORCE_HOME ?? "", "force.db")));
});
