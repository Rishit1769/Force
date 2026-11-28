import { execFileSync } from "node:child_process";
import type { ImplementationPlan } from "./plan.ts";
import type { WorkerConfig } from "./runtime/config.ts";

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

// Check the source tree inside the container. A checkout of the exact commit
// keeps tests from passing on uncommitted edits or modifying the host workspace.
const VERIFY = `
git -C /source -c core.fsmonitor=false -c core.untrackedCache=false status --porcelain=v1 --no-renames --untracked-files=no -- . \
  ':(exclude)dream_build.md' > /tmp/force-status
if [ -s /tmp/force-status ]; then
  echo "Tracked project changes need review and a local commit before verification." >&2
  exit 74
fi
git clone -q --no-local --no-checkout /source /opt/worker/verification
git -C /opt/worker/verification -c advice.detachedHead=false checkout -q --detach "$1"
cd /opt/worker/verification
exec sh -ec "$2"
`;

export function verificationArgs(opts: {
  id: string; name: string; head: string; repo: string; command: string; worker: WorkerConfig;
}): string[] {
  const { id, name, head, repo, command, worker } = opts;
  const uid = process.getuid?.() ?? 501;
  const gid = process.getgid?.() ?? 20;
  if (uid === 0) throw new Error("Verification requires a non-root FORCE host user.");
  return [
    "run", "--rm", "--name", name, "--pull=never", "--user", `${uid}:${gid}`,
    "--cap-drop", "ALL", "--security-opt", "no-new-privileges", "--network", `force-int-${id}`,
    "--pids-limit", String(worker.pids), "--cpus", String(worker.cpus),
    "--memory", `${worker.memoryMb}m`, "-v", `${repo}:/source:ro`,
    "--env", "GIT_OPTIONAL_LOCKS=0", "--env", "GIT_CONFIG_COUNT=1",
    "--env", "GIT_CONFIG_KEY_0=safe.directory", "--env", "GIT_CONFIG_VALUE_0=/source",
    "--env", "NPM_CONFIG_REGISTRY=http://force-proxy:8080/npm/",
    "--env", "PIP_INDEX_URL=http://force-proxy:8080/pypi/simple/",
    "--env", "PIP_TRUSTED_HOST=force-proxy",
    worker.image, "sh", "-ec", VERIFY, "force-verification", head, command,
  ];
}
