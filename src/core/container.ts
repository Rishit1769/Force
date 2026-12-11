import { createHash } from "node:crypto";
import { lstatSync, readdirSync, readFileSync, readlinkSync } from "node:fs";
import { join } from "node:path";
import type { ForceConfig } from "./config.ts";

/**
 * Experimental container mode. The container sees the repository and a state
 * directory of its own, nothing else from the host. Network egress is not
 * restricted unless you attach a network that restricts it.
 */
export interface ContainerSpec {
  image: string;
  name: string;
  repo: string;
  state: string;
  uid: number;
  gid: number;
  tty: boolean;
  settings: ForceConfig["container"];
  /** Passed by name, so values never appear in a process listing. */
  envNames: string[];
  env: Record<string, string>;
  command: string[];
}

export function containerName(projectId: string): string {
  // One fixed name per project: Docker refuses a second concurrent run.
  return "force-" + projectId;
}

export function containerStateDir(forceHome: string, projectId: string): string {
  return join(forceHome, "containers", projectId);
}

export function containerArgs(spec: ContainerSpec): string[] {
  const bind = (source: string, target: string, readOnly = false) => {
    // --mount is comma separated; a comma in a path would add mount options.
    if (source.includes(",") || source.includes("\n")) throw new Error("Path cannot be mounted: " + source);
    return ["--mount", `type=bind,source=${source},target=${target}${readOnly ? ",readonly" : ""}`];
  };
  if (spec.uid === 0) throw new Error("Container mode does not run as root. Run FORCE as an ordinary user.");
  return [
    "run", "--rm", "--init", "--name", spec.name,
    "--interactive", ...(spec.tty ? ["--tty"] : []),
    "--user", `${spec.uid}:${spec.gid}`,
    "--cap-drop", "ALL", "--security-opt", "no-new-privileges",
    "--read-only", "--tmpfs", "/tmp:rw,exec,nosuid,size=1g",
    "--pids-limit", "512", "--memory", spec.settings.memory, "--cpus", spec.settings.cpus,
    "--network", spec.settings.network,
    ...bind(spec.repo, "/workspace"),
    // A mount point cannot be renamed, so .git cannot be swapped out. Hooks and
    // config would run on your host the next time you use Git there.
    ...bind(join(spec.repo, ".git"), "/workspace/.git"),
    ...bind(join(spec.repo, ".git", "hooks"), "/workspace/.git/hooks", true),
    ...bind(join(spec.repo, ".git", "config"), "/workspace/.git/config", true),
    ...bind(spec.state, "/state"),
    "--workdir", "/workspace",
    ...Object.entries(spec.env).flatMap(([name, value]) => ["--env", `${name}=${value}`]),
    ...spec.envNames.flatMap((name) => ["--env", name]),
    spec.image, ...spec.command,
  ];
}

/**
 * Fingerprint of what Git would execute on the host. The read-only mounts stop
 * ordinary writes, but .git itself can be renamed and replaced from inside, so
 * this is compared before and after every run.
 */
export function gitGuard(repo: string): string {
  const digest = createHash("sha256");
  const add = (path: string) => {
    try {
      const stat = lstatSync(path);
      digest.update(`${path}\0${stat.ino}\0${stat.mode}\0`);
      if (stat.isSymbolicLink()) digest.update(readlinkSync(path));
      else if (stat.isFile()) digest.update(readFileSync(path));
      else if (stat.isDirectory() && path.endsWith("hooks")) for (const name of readdirSync(path).sort()) add(join(path, name));
    } catch {
      digest.update(path + "\0missing\0");
    }
  };
  add(join(repo, ".git"));
  add(join(repo, ".git", "config"));
  add(join(repo, ".git", "config.worktree"));
  add(join(repo, ".git", "hooks"));
  return digest.digest("hex");
}

export const EGRESS_ALIAS = "force-egress";

export function egressNames(projectId: string): { network: string; proxy: string } {
  return { network: "force-net-" + projectId, proxy: "force-egress-" + projectId };
}

/** Hostnames reachable under the "provider" network policy. */
export function providerHosts(orch: "claude" | "codex", env: NodeJS.ProcessEnv, extra: string[]): string[] {
  const hosts = orch === "claude" ? ["api.anthropic.com"] : ["api.openai.com", "chatgpt.com", "auth.openai.com"];
  const base = env[orch === "claude" ? "ANTHROPIC_BASE_URL" : "OPENAI_BASE_URL"];
  if (base) {
    try { hosts.push(new URL(base).hostname); } catch { /* the agent reports an invalid base URL */ }
  }
  return [...new Set([...hosts, ...extra])];
}
