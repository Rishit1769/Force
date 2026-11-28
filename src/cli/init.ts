import { execFileSync } from "node:child_process";
import { readFileSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join, resolve, sep } from "node:path";
import { createInterface } from "node:readline";
import { forceHome, projectId } from "../core/paths.ts";
import {
  openRegistry,
  type Project,
  type ProjectState,
  type Registry,
  TransitionError,
} from "../core/registry.ts";
import { readFileInside, realRoot, writeFileInside } from "../core/safefs.ts";
import { safeScan } from "../core/scan.ts";
import { readSpec } from "../core/spec.ts";

export interface CliIo {
  stdout: { write(chunk: string): unknown };
  stderr: { write(chunk: string): unknown };
  stdinIsTTY: boolean;
  stdoutIsTTY: boolean;
  readLine: () => Promise<string>;
  env: NodeJS.ProcessEnv;
  cwd: string;
}

function makeReadLine(): () => Promise<string> {
  return () =>
    new Promise<string>((resolveLine) => {
      const rl = createInterface({ input: process.stdin, output: process.stdout });
      let settled = false;
      const finish = (line: string): void => {
        if (settled) return;
        settled = true;
        rl.close();
        resolveLine(line);
      };
      rl.once("line", (line) => finish(`${line}\n`));
      rl.once("close", () => finish(""));
    });
}

export function defaultIo(): CliIo {
  return {
    stdout: process.stdout,
    stderr: process.stderr,
    stdinIsTTY: Boolean(process.stdin.isTTY),
    stdoutIsTTY: Boolean(process.stdout.isTTY),
    readLine: makeReadLine(),
    env: process.env,
    cwd: process.cwd(),
  };
}

function say(io: CliIo, line: string): void {
  io.stdout.write(`${line}\n`);
}

function warn(io: CliIo, line: string): void {
  io.stderr.write(`${line}\n`);
}

function canon(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return resolve(path);
  }
}

function equalsOrInside(root: string, base: string): boolean {
  const real = canon(base);
  return root === real || root.startsWith(real + sep);
}

function readProtectedFile(): string[] {
  let text: string;
  try {
    text = readFileSync(join(forceHome(), "protected"), "utf8");
  } catch {
    return [];
  }
  const entries: string[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (line === "" || line.startsWith("#")) continue;
    entries.push(line);
  }
  return entries;
}

/** FR-1 / §8.6: never initialize a home directory, a tool dir, or an explicit protected path. */
export function isProtectedPath(root: string): boolean {
  const home = homedir();
  const exact = new Set([canon("/"), canon(home), canon(join(home, "ds-lab")), canon(forceHome())]);
  if (exact.has(root)) return true;

  const inside = [
    ".hermes",
    ".claude",
    ".codex",
    ".local",
    "Library",
  ].map((name) => canon(join(home, name)));
  inside.push(canon(forceHome()));
  for (const base of inside) {
    if (root === base || root.startsWith(base + sep)) return true;
  }

  for (const entry of readProtectedFile()) {
    if (equalsOrInside(root, entry) || root === canon(entry)) return true;
  }
  return false;
}

function gitRoot(cwd: string): string {
  return execFileSync("git", ["-C", cwd, "rev-parse", "--show-toplevel"], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
  }).trim();
}

const RUN_DS_TEMPLATE = (root: string): string =>
  [
    "#!/bin/bash",
    "# FORCE-generated. Runs one DeepSeek worker via ds in the isolated FORCE runtime.",
    `cd "${root}"`,
    'ds "$(cat "$1")" > "$2" 2>&1',
    'echo "EXIT=$?" >> "$2"',
    "",
  ].join("\n");

interface ScaffoldResult {
  changed: boolean;
}

function ensureFile(root: string, rel: string, data: string, mode?: number): boolean {
  // writeFileInside is the only writer; probe through the same jailed reader.
  if (readFileInside(root, rel) !== null) return false;
  writeFileInside(root, rel, data, mode);
  return true;
}

function scaffold(root: string, name: string): ScaffoldResult {
  let changed = false;
  if (ensureFile(root, "docs/review/briefs/.gitkeep", "")) changed = true;
  if (ensureFile(root, "docs/review/runs/run-ds.sh", RUN_DS_TEMPLATE(root), 0o755)) changed = true;
  const progress = [
    `# PROGRESS — ${name}`,
    "",
    "| Phase | Status | Briefs | Worker sessions | Verified by orchestrator |",
    "|---|---|---|---|---|",
    "",
  ].join("\n");
  if (ensureFile(root, "PROGRESS.md", progress)) changed = true;
  return { changed };
}

function transition(reg: Registry, project: Project, to: ProjectState, reason: string): Project {
  try {
    return reg.setState(project.id, to, reason);
  } catch (error) {
    if (error instanceof TransitionError) return project;
    throw error;
  }
}

export async function cmdInit(args: string[], io: CliIo = defaultIo()): Promise<number> {
  void args;
  let toplevel: string;
  try {
    toplevel = gitRoot(io.cwd);
  } catch {
    warn(io, "Not a git repository.");
    return 2;
  }

  let root: string;
  try {
    root = realRoot(toplevel);
  } catch {
    warn(io, "Not a git repository.");
    return 2;
  }

  if (isProtectedPath(root)) {
    warn(io, `Refusing to initialize a protected path: ${root}`);
    return 2;
  }

  const spec = readSpec(root);
  const scan = safeScan(root);
  const id = projectId(root);
  const name = basename(root);

  const reg = openRegistry();
  try {
    const existing = reg.getProjectByPath(root);
    const previousHash = existing?.specHash ?? null;
    const currentHash = spec?.hash ?? null;

    const approvedNow = spec !== null && reg.getApproval(id, spec.hash) !== undefined;
    const changedSinceApproval =
      spec !== null &&
      previousHash !== null &&
      previousHash !== spec.hash &&
      reg.getApproval(id, previousHash) !== undefined;

    const scaffolded = scaffold(root, name).changed;

    const inserted = reg.upsertProject({
      id,
      name,
      path: root,
      state: "initialized",
      specHash: currentHash,
      specStatus: spec?.status ?? null,
      scanJson: JSON.stringify(scan),
    });

    if (spec === null) {
      say(io, "No dream_build.md found. Write one from ~/ds-lab/templates/dream_build.md, then run force init again.");
    }
    if (changedSinceApproval) {
      say(io, "dream_build.md changed since approval; approve again.");
    }

    let target: ProjectState = spec === null ? "initialized" : approvedNow ? "ready" : "awaiting_approval";

    if (spec !== null && !approvedNow && spec.statusApproved) {
      if (io.env.FORCE_RUN_ID !== undefined) {
        say(io, "Approval needs an interactive terminal.");
      } else if (!io.stdinIsTTY || !io.stdoutIsTTY) {
        say(io, "Approval needs an interactive terminal.");
      } else {
        io.stdout.write(
          [
            `Spec:   ${root}/dream_build.md`,
            `Hash:   ${spec.hash.slice(0, 12)}`,
            `Status: ${spec.status ?? ""}`,
            `Approve dream_build.md ${spec.hash.slice(0, 12)} for autonomous build? Type APPROVE to confirm:`,
          ].join("\n") + "\n",
        );
        const answer = (await io.readLine()).replace(/\n$/, "");
        if (answer === "APPROVE") {
          reg.recordApproval(id, spec.hash, io.env.USER ?? "unknown");
          target = "ready";
          say(io, "Approved. State: ready");
        } else {
          target = "awaiting_approval";
          say(io, "Not approved.");
        }
      }
    }

    const reason =
      target === "initialized"
        ? "no dream_build.md"
        : target === "ready"
          ? "spec approved"
          : changedSinceApproval
            ? "spec changed since approval"
            : "spec approval pending";
    const current = reg.getProject(id) ?? inserted;
    const after = transition(reg, current, target, reason);

    const unchanged =
      existing !== undefined &&
      previousHash === currentHash &&
      existing.state === after.state &&
      !scaffolded;
    if (unchanged) {
      say(io, `Already initialized: ${name} (${after.state})`);
    } else {
      say(io, `Initialized ${name} (${after.state})`);
    }
    return 0;
  } finally {
    reg.close();
  }
}
