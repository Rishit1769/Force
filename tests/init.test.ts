import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { cmdInit, type CliIo } from "../src/cli/init.ts";
import { openRegistry } from "../src/core/registry.ts";
import { projectId } from "../src/core/paths.ts";
import { readSpec } from "../src/core/spec.ts";

interface Harness {
  home: string;
  repo: string;
  init: (options?: FakeOptions) => Promise<{ code: number; out: string; err: string }>;
}

interface FakeOptions {
  lines?: string[];
  tty?: boolean;
  env?: NodeJS.ProcessEnv;
  cwd?: string;
}

function makeIo(cwd: string, options: FakeOptions = {}) {
  const out: string[] = [];
  const err: string[] = [];
  const lines = [...(options.lines ?? [])];
  const io: CliIo = {
    stdout: { write: (chunk: string) => { out.push(chunk); return true; } },
    stderr: { write: (chunk: string) => { err.push(chunk); return true; } },
    stdinIsTTY: options.tty ?? false,
    stdoutIsTTY: options.tty ?? false,
    readLine: async () => lines.shift() ?? "",
    env: options.env ?? {},
    cwd,
  };
  return { io, out: () => out.join(""), err: () => err.join("") };
}

function makeHarness(t: { after: (fn: () => void) => void }): Harness {
  const previous = process.env.FORCE_HOME;
  const home = realpathSync(mkdtempSync(join(tmpdir(), "force-home-")));
  const repo = realpathSync(mkdtempSync(join(tmpdir(), "force-repo-")));
  execFileSync("git", ["init", "-q", repo], { stdio: "ignore" });
  process.env.FORCE_HOME = home;
  t.after(() => {
    if (previous === undefined) delete process.env.FORCE_HOME;
    else process.env.FORCE_HOME = previous;
    rmSync(home, { recursive: true, force: true });
    rmSync(repo, { recursive: true, force: true });
  });
  return {
    home,
    repo,
    async init(options: FakeOptions = {}) {
      const fake = makeIo(options.cwd ?? repo, options);
      const code = await cmdInit([], fake.io);
      return { code, out: fake.out(), err: fake.err() };
    },
  };
}

function writeSpec(repo: string, status: string, extra = ""): void {
  const body = [
    "# Demo build",
    "",
    `**Status:** ${status}`,
    "",
    "## 12. Phases",
    "| Phase | Goal |",
    "|---|---|",
    "| P1 | core |",
    "",
    extra,
  ].join("\n");
  writeFileSync(join(repo, "dream_build.md"), body);
}

function mtimes(paths: string[]): number[] {
  return paths.map((path) => statSync(path).mtimeMs);
}

test("a DRAFT spec registers awaiting_approval and records the hash", async (t) => {
  const h = makeHarness(t);
  writeSpec(h.repo, "DRAFT");
  const result = await h.init();
  assert.equal(result.code, 0);
  assert.match(result.out, new RegExp(`Initialized ${basename(h.repo)} \\(awaiting_approval\\)`));

  const spec = readSpec(h.repo);
  assert.ok(spec !== null);
  const reg = openRegistry();
  try {
    const project = reg.getProjectByPath(h.repo);
    assert.ok(project !== undefined);
    assert.equal(project.state, "awaiting_approval");
    assert.equal(project.specHash, spec.hash);
    assert.equal(project.specStatus, "DRAFT");
    assert.equal(project.id, projectId(h.repo));
    assert.equal(reg.getApproval(project.id, spec.hash), undefined);
    assert.ok(project.scanJson !== null);
  } finally {
    reg.close();
  }

  const runDs = join(h.repo, "docs/review/runs/run-ds.sh");
  assert.equal(statSync(runDs).mode & 0o777, 0o755);
  assert.equal(
    readFileSync(runDs, "utf8"),
    [
      "#!/bin/bash",
      "# FORCE-generated. Runs one DeepSeek worker via ds in the isolated FORCE runtime.",
      `cd "${h.repo}"`,
      'ds "$(cat "$1")" > "$2" 2>&1',
      'echo "EXIT=$?" >> "$2"',
      "",
    ].join("\n"),
  );
  assert.equal(readFileSync(join(h.repo, "docs/review/briefs/.gitkeep"), "utf8"), "");
  assert.equal(
    readFileSync(join(h.repo, "PROGRESS.md"), "utf8"),
    `# PROGRESS — ${basename(h.repo)}\n\n| Phase | Status | Briefs | Worker sessions | Verified by orchestrator |\n|---|---|---|---|---|\n`,
  );
});

test("a second unchanged run prints Already initialized and touches no files", async (t) => {
  const h = makeHarness(t);
  writeSpec(h.repo, "DRAFT");
  const first = await h.init();
  assert.equal(first.code, 0);

  const files = [
    join(h.repo, "dream_build.md"),
    join(h.repo, "PROGRESS.md"),
    join(h.repo, "docs/review/runs/run-ds.sh"),
    join(h.repo, "docs/review/briefs/.gitkeep"),
  ];
  const before = mtimes(files);
  const contents = files.map((path) => readFileSync(path, "utf8"));

  const second = await h.init();
  assert.equal(second.code, 0);
  assert.match(second.out, new RegExp(`Already initialized: ${basename(h.repo)} \\(awaiting_approval\\)`));
  assert.deepEqual(mtimes(files), before);
  assert.deepEqual(files.map((path) => readFileSync(path, "utf8")), contents);
});

test("APPROVED spec in a TTY plus APPROVE records the approval and goes ready", async (t) => {
  const h = makeHarness(t);
  writeSpec(h.repo, "APPROVED (by dev, 2026-11-28)");
  const result = await h.init({ tty: true, env: { USER: "tester" }, lines: ["APPROVE\n"] });
  assert.equal(result.code, 0);
  assert.match(result.out, /Spec:   .*dream_build\.md/);
  assert.match(result.out, /Approve dream_build\.md [0-9a-f]{12} for autonomous build\? Type APPROVE to confirm:/);
  assert.match(result.out, /Approved\. State: ready/);
  assert.match(result.out, new RegExp(`Initialized ${basename(h.repo)} \\(ready\\)`));

  const spec = readSpec(h.repo);
  assert.ok(spec !== null);
  const reg = openRegistry();
  try {
    const project = reg.getProjectByPath(h.repo);
    assert.ok(project !== undefined);
    assert.equal(project.state, "ready");
    const approval = reg.getApproval(project.id, spec.hash);
    assert.ok(approval !== undefined);
    assert.equal(approval.approvedBy, "tester");
  } finally {
    reg.close();
  }
});

test("any input other than APPROVE is Not approved", async (t) => {
  const h = makeHarness(t);
  writeSpec(h.repo, "APPROVED");
  const result = await h.init({ tty: true, lines: ["yes\n"] });
  assert.equal(result.code, 0);
  assert.match(result.out, /Not approved\./);

  const spec = readSpec(h.repo);
  assert.ok(spec !== null);
  const reg = openRegistry();
  try {
    const project = reg.getProjectByPath(h.repo);
    assert.ok(project !== undefined);
    assert.equal(project.state, "awaiting_approval");
    assert.equal(reg.getApproval(project.id, spec.hash), undefined);
  } finally {
    reg.close();
  }
});

test("non-TTY approval is refused", async (t) => {
  const h = makeHarness(t);
  writeSpec(h.repo, "APPROVED");
  const result = await h.init({ tty: false, lines: ["APPROVE\n"] });
  assert.equal(result.code, 0);
  assert.match(result.out, /Approval needs an interactive terminal\./);
  const reg = openRegistry();
  try {
    assert.equal(reg.getProjectByPath(h.repo)?.state, "awaiting_approval");
  } finally {
    reg.close();
  }
});

test("FORCE_RUN_ID refuses approval even in a TTY", async (t) => {
  const h = makeHarness(t);
  writeSpec(h.repo, "APPROVED");
  const result = await h.init({
    tty: true,
    env: { FORCE_RUN_ID: "run-1" },
    lines: ["APPROVE\n"],
  });
  assert.equal(result.code, 0);
  assert.match(result.out, /Approval needs an interactive terminal\./);
  const reg = openRegistry();
  try {
    assert.equal(reg.getProjectByPath(h.repo)?.state, "awaiting_approval");
  } finally {
    reg.close();
  }
});

test("editing the spec after approval returns to awaiting_approval", async (t) => {
  const h = makeHarness(t);
  writeSpec(h.repo, "APPROVED");
  const first = await h.init({ tty: true, env: { USER: "tester" }, lines: ["APPROVE\n"] });
  assert.match(first.out, /Approved\. State: ready/);

  writeFileSync(join(h.repo, "dream_build.md"), `${readFileSync(join(h.repo, "dream_build.md"), "utf8")}\nextra line\n`);
  const second = await h.init({ tty: true, lines: ["no\n"] });
  assert.equal(second.code, 0);
  assert.match(second.out, /dream_build\.md changed since approval; approve again\./);

  const changedSpec = readSpec(h.repo);
  assert.ok(changedSpec !== null);
  const reg = openRegistry();
  try {
    const project = reg.getProjectByPath(h.repo);
    assert.ok(project !== undefined);
    assert.equal(project.state, "awaiting_approval");
    assert.equal(project.specHash, changedSpec.hash);
  } finally {
    reg.close();
  }
});

test("FORCE_HOME itself is a protected path", async (t) => {
  const h = makeHarness(t);
  execFileSync("git", ["init", "-q", h.home], { stdio: "ignore" });
  const result = await h.init({ cwd: h.home });
  assert.equal(result.code, 2);
  assert.match(result.err, /Refusing to initialize a protected path: /);
});

test("a listed protected path is refused", async (t) => {
  const h = makeHarness(t);
  writeFileSync(join(h.home, "protected"), `# keep out\n${h.repo}\n`);
  const result = await h.init();
  assert.equal(result.code, 2);
  assert.match(result.err, /Refusing to initialize a protected path: /);
});

test("not a git repository exits 2", async (t) => {
  const h = makeHarness(t);
  const plain = realpathSync(mkdtempSync(join(tmpdir(), "force-plain-")));
  try {
    const result = await h.init({ cwd: plain });
    assert.equal(result.code, 2);
    assert.match(result.err, /Not a git repository\./);
  } finally {
    rmSync(plain, { recursive: true, force: true });
  }
});

test("an existing run-ds.sh is not overwritten", async (t) => {
  const h = makeHarness(t);
  const dir = join(h.repo, "docs/review/runs");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "run-ds.sh"), "#!/bin/sh\necho custom\n");
  const result = await h.init();
  assert.equal(result.code, 0);
  assert.equal(readFileSync(join(dir, "run-ds.sh"), "utf8"), "#!/bin/sh\necho custom\n");
  assert.equal(statSync(join(dir, "run-ds.sh")).mode & 0o777, 0o644);
});
