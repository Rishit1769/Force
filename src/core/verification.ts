import { execFile, execFileSync } from "node:child_process";
import type { ImplementationPlan } from "./plan.ts";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

function git(repo: string, args: string[]): string | null {
  try {
    return execFileSync("git", ["--no-replace-objects", "-C", repo, ...args], {
      env: { ...process.env, GIT_NO_LAZY_FETCH: "1", GIT_OPTIONAL_LOCKS: "0" },
      encoding: "utf8", timeout: 5000, stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    return null;
  }
}

export function committedHead(repo: string): string | null {
  const head = git(repo, ["rev-parse", "--verify", "HEAD^{commit}"]);
  return head !== null && /^(?:[a-f\d]{40}|[a-f\d]{64})$/.test(head) ? head : null;
}

export function verifyCommits(repo: string, head: string, plan: ImplementationPlan): boolean {
  const commits = new Set(plan.phases.flatMap((phase) => phase.tasks.flatMap((task) => task.commits)));
  return commits.size > 0 && [...commits].every((sha) =>
    git(repo, ["merge-base", "--is-ancestor", sha, head]) !== null &&
    git(repo, ["cat-file", "-t", sha]) === "commit");
}


/** Rerun checks on the exact committed revision in a disposable local checkout. */
export async function verifyHost(opts: {
  repo: string; head: string; command: string; env: NodeJS.ProcessEnv;
  timeoutMs: number; signal?: AbortSignal;
}): Promise<{ status: number | null; output: string }> {
  const dirty = git(opts.repo, ["status", "--porcelain=v1", "--untracked-files=no", "--", ".", ":(exclude)dream_build.md"]);
  if (dirty === null || dirty !== "") return { status: 74, output: "Tracked project changes need review and a local commit before verification." };
  const root = mkdtempSync(join(tmpdir(), "force-verification-"));
  const directory = join(root, "repo");
  try {
    execFileSync("git", ["clone", "-q", "--no-local", "--no-checkout", opts.repo, directory], { env: opts.env, timeout: 30_000, stdio: "pipe" });
    execFileSync("git", ["-C", directory, "-c", "advice.detachedHead=false", "checkout", "-q", "--detach", opts.head], { env: opts.env, timeout: 30_000, stdio: "pipe" });
    return await new Promise(resolve => {
      execFile("/bin/sh", ["-ec", opts.command], { cwd: directory, env: opts.env,
        signal: opts.signal, timeout: opts.timeoutMs, maxBuffer: 4 * 1024 * 1024 }, (error, stdout, stderr) => {
        resolve({ status: error === null ? 0 : typeof error.code === "number" ? error.code : null,
          output: [stdout, stderr].filter(Boolean).join("\n") });
      });
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}
