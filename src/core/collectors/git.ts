import { execFileSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { resolve } from "node:path";
import { srcAvailable, srcMissing, type Src } from "./hermes.ts";

export interface GitCommit {
  hash: string;
  author: string;
  date: string;
  subject: string;
}

export interface GitActivity {
  branch: string | null;
  log: GitCommit[];
  dirty: string[];
  dirtyCount: number;
  phases: { phase: string; commits: number }[];
}

const TIMEOUT_MS = 5000;

function git(repo: string, args: string[]): string {
  return execFileSync("git", ["-C", repo, "-c", "core.fsmonitor=false", ...args], {
    encoding: "utf8",
    timeout: TIMEOUT_MS,
    stdio: ["ignore", "pipe", "pipe"],
  });
}

function canon(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return resolve(path);
  }
}

/** Read-only git activity: last 50 commits, branch, dirty files, per-phase counts. */
export function gitActivity(repo: string): Src<GitActivity> {
  let root: string;
  try {
    root = git(repo, ["rev-parse", "--show-toplevel"]).trim();
  } catch (error) {
    return srcMissing(`not a git repository or git failed: ${(error as Error).message.slice(0, 200)}`);
  }
  if (canon(root) !== canon(repo)) {
    return srcMissing("path is not the repository root");
  }

  let branch: string | null = null;
  try {
    branch = git(repo, ["rev-parse", "--abbrev-ref", "HEAD"]).trim();
  } catch {
    branch = null;
  }

  let log: GitCommit[] = [];
  try {
    const raw = git(repo, ["log", "-n", "50", "--format=%H%x1f%an%x1f%aI%x1f%s"]);
    log = raw
      .split("\n")
      .filter((line) => line.trim() !== "")
      .map((line) => {
        const [hash = "", author = "", date = "", subject = ""] = line.split("\x1f");
        return { hash, author, date, subject };
      });
  } catch {
    log = [];
  }

  let dirty: string[] = [];
  try {
    dirty = git(repo, ["status", "--porcelain=v1"])
      .split("\n")
      .filter((line) => line.trim() !== "");
  } catch {
    dirty = [];
  }

  const phaseCounts = new Map<string, number>();
  for (const commit of log) {
    const match = /^(P\d+)\b/.exec(commit.subject);
    if (match === null) continue;
    phaseCounts.set(match[1], (phaseCounts.get(match[1]) ?? 0) + 1);
  }

  const newest = log.length > 0 ? log[0].date : null;
  return srcAvailable(
    {
      branch,
      log,
      dirty,
      dirtyCount: dirty.length,
      phases: [...phaseCounts.entries()]
        .sort((a, b) => a[0].localeCompare(b[0]))
        .map(([phase, commits]) => ({ phase, commits })),
    },
    newest,
  );
}
