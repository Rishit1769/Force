import { spawn, spawnSync } from "node:child_process";
import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { ConfigError, executionMode, loadConfig, type ForceConfig } from "../core/config.ts";
import { containerArgs, containerName, containerStateDir, EGRESS_ALIAS, egressNames, gitGuard, providerHosts } from "../core/container.ts";
import { filterEnv } from "../core/env.ts";
import { forceHome, projectId } from "../core/paths.ts";
import { openRegistry } from "../core/registry.ts";
import { writeFileInside } from "../core/safefs.ts";
import { resolveWorkflow, WorkflowError, type Workflow } from "../core/workflow.ts";
import { resolveRepo } from "./common.ts";
import { defaultIo, isProtectedPath, type CliIo } from "./init.ts";
import { minimalGitConfig } from "./launch.ts";

const INSTALL = fileURLToPath(new URL("../../", import.meta.url));
const CREDENTIALS = {
  claude: ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_BASE_URL", "CLAUDE_CODE_OAUTH_TOKEN"],
  codex: ["OPENAI_API_KEY", "OPENAI_BASE_URL", "CODEX_API_KEY"],
};
const DOCKER_ENV = ["DOCKER_HOST", "DOCKER_CONTEXT", "DOCKER_CONFIG", "DOCKER_CERT_PATH", "DOCKER_TLS_VERIFY"];

export function imageName(config: ForceConfig): string {
  if (config.container.image !== null) return config.container.image;
  const { version } = JSON.parse(readFileSync(join(INSTALL, "package.json"), "utf8")) as { version: string };
  return "force-agent:" + version;
}

export interface DockerClient {
  /** Run a short docker command; returns its exit status and output. */
  query(args: string[], env: NodeJS.ProcessEnv): { status: number | null; stdout: string };
  /** Run docker attached to this terminal. */
  attach(args: string[], env: NodeJS.ProcessEnv, name: string | null): Promise<number>;
}

export const docker: DockerClient = {
  query(args, env) {
    const result = spawnSync("docker", args, { env, encoding: "utf8", timeout: 30_000 });
    return { status: result.error ? null : result.status, stdout: result.stdout ?? "" };
  },
  attach(args, env, name) {
    return new Promise((resolve) => {
      const child = spawn("docker", args, { env, stdio: "inherit" });
      const stop = () => { if (name !== null) spawnSync("docker", ["stop", "--timeout", "15", name], { env, stdio: "ignore", timeout: 60_000 }); };
      process.on("SIGINT", stop);
      process.on("SIGTERM", stop);
      const done = (code: number) => {
        process.off("SIGINT", stop);
        process.off("SIGTERM", stop);
        resolve(code);
      };
      child.once("error", () => done(127));
      child.once("close", (code) => done(code ?? 130));
    });
  },
};

function dockerEnv(env: NodeJS.ProcessEnv, pass: string[] = []): NodeJS.ProcessEnv {
  return filterEnv(env, "check", [...DOCKER_ENV, ...pass]);
}

function ready(io: CliIo, client: DockerClient): boolean {
  const info = client.query(["info", "--format", "{{.ServerVersion}}"], dockerEnv(io.env));
  if (info.status === 0) return true;
  io.stderr.write(info.status === null
    ? "Container mode needs the docker command, which was not found.\n"
    : "Container mode needs a running Docker engine; 'docker info' failed.\n");
  return false;
}

/** `force container build` */
export async function cmdContainer(args: string[], io: CliIo = defaultIo(), client: DockerClient = docker): Promise<number> {
  if (args[0] !== "build" || args.length !== 1) {
    io.stderr.write("Usage: force container build\n");
    return 2;
  }
  let config: ForceConfig;
  try { config = loadConfig(io.env); }
  catch (error) {
    if (!(error instanceof ConfigError)) throw error;
    io.stderr.write(error.message + "\n");
    return 3;
  }
  if (!ready(io, client)) return 3;
  return client.attach(["build", "--tag", imageName(config), "--file",
    join(INSTALL, "runtime", "container", "Dockerfile"), INSTALL], dockerEnv(io.env), null);
}

/** Whether this command was asked to run in a container (flag, environment or config). */
export function wantsContainer(args: string[], env: NodeJS.ProcessEnv): boolean {
  if (env.FORCE_CONTAINER === "1") return false;
  try {
    return executionMode(args, env, loadConfig(env)) === "container";
  } catch (error) {
    // The command itself reports configuration errors.
    if (error instanceof ConfigError) return args.includes("--container");
    throw error;
  }
}

/** Stored locks and PIDs belong to a container that no longer exists. */
function clearDeadContainerState(registryFile: string): void {
  if (!existsSync(registryFile)) return;
  const reg = openRegistry(registryFile);
  try {
    reg.prepare("DELETE FROM locks").run();
    reg.prepare("UPDATE runs SET pid = NULL WHERE ended_at IS NULL").run();
  } finally {
    reg.close();
  }
}

export async function runInContainer(command: "init" | "claude" | "codex" | "status", args: string[],
  io: CliIo = defaultIo(), client: DockerClient = docker): Promise<number> {
  const fail = (message: string, code = 3) => { io.stderr.write(message + "\n"); return code; };
  let config: ForceConfig;
  let workflow: Workflow;
  try {
    config = loadConfig(io.env);
    executionMode(args, io.env, config);
    workflow = resolveWorkflow(io.env);
  } catch (error) {
    if (!(error instanceof ConfigError || error instanceof WorkflowError)) throw error;
    return fail(error.message);
  }
  const repo = resolveRepo(io);
  if (repo === null) return fail("Not a git repository.", 2);
  if (isProtectedPath(repo)) return fail("Refusing to mount a protected path: " + repo, 2);
  try {
    if (!lstatSync(join(repo, ".git")).isDirectory()) throw new Error();
  } catch {
    return fail("Container mode does not support linked worktrees or submodules: .git must be a directory.");
  }
  if (!ready(io, client)) return 3;
  const image = imageName(config);
  if (client.query(["image", "inspect", "--format", "{{.Id}}", image], dockerEnv(io.env)).status !== 0) {
    return fail(`Container image ${image} not found. Run 'force container build' first.`);
  }
  const id = projectId(repo);
  const name = containerName(id);
  const running = client.query(["ps", "--all", "--quiet", "--filter", `name=^${name}$`], dockerEnv(io.env));
  if (running.status !== 0) return fail("Could not check for a running FORCE container.");
  if (running.stdout.trim()) {
    return fail(`A FORCE container for this project already exists (${name}). Wait for it, or remove it with 'docker rm -f ${name}'.`);
  }

  const state = containerStateDir(forceHome(), id);
  for (const dir of [state, join(state, "force"), join(state, "home")]) {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    chmodSync(dir, 0o700);
  }
  if (workflow.source === "bundled") rmSync(join(state, "force", "workflow.md"), { force: true });
  else writeFileInside(state, "force/workflow.md", workflow.text, 0o600);
  writeFileInside(state, "home/.gitconfig", minimalGitConfig() + "[safe]\n\tdirectory = /workspace\n", 0o600);
  clearDeadContainerState(join(state, "force", "force.db"));
  mkdirSync(join(repo, ".git", "hooks"), { recursive: true });

  const launches = command === "claude" || command === "codex";
  const containerEnv: Record<string, string> = {
    HOME: "/state/home", FORCE_HOME: "/state/force", FORCE_CONTAINER: "1", FORCE_NO_WORKERS: "1",
    FORCE_ENV_FORWARD: config.forward.join(","), ...(launches ? { FORCE_EXECUTION_MODE: "unattended" } : {}),
  };
  // A forwarded host value must not override the container's own paths or FORCE settings.
  const envNames = [...(launches ? CREDENTIALS[command] : []), ...config.forward].filter((key) =>
    io.env[key] !== undefined && !(key in containerEnv) && !["PATH", "TMPDIR"].includes(key) && !key.startsWith("DOCKER_"));
  const uid = process.getuid!(), gid = process.getgid!();
  const policy = launches ? config.container.network : "none";
  const egress = egressNames(id);
  if (policy === "provider") {
    const proxyEnv = ["HTTPS_PROXY", "HTTP_PROXY", "NO_PROXY", "CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC"];
    containerEnv.HTTPS_PROXY = containerEnv.HTTP_PROXY = `http://${EGRESS_ALIAS}:8080`;
    containerEnv.NO_PROXY = "localhost,127.0.0.1";
    containerEnv.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC = "1";
    containerEnv.FORCE_ENV_FORWARD = [...config.forward, ...proxyEnv].join(",");
  }
  const dockerArgs = containerArgs({
    image, name, repo, state, uid, gid, tty: io.stdinIsTTY && io.stdoutIsTTY, envNames,
    settings: { ...config.container, network: policy === "provider" ? egress.network : policy },
    env: containerEnv,
    command: ["force", command, ...args.filter((arg) => arg !== "--container")],
  });
  if (launches) {
    io.stdout.write("Container mode (experimental): permission checks are bypassed inside the container; " +
      "workers are unavailable; network '" + policy + "'.\n");
    if (Object.keys(config.mcpServers).length > 0) {
      io.stderr.write("MCP servers in config.json are not passed to container runs.\n");
    }
  }
  const removeEgress = () => {
    client.query(["rm", "--force", egress.proxy], dockerEnv(io.env));
    client.query(["network", "rm", egress.network], dockerEnv(io.env));
  };
  if (policy === "provider") {
    const hosts = providerHosts(command as "claude" | "codex", io.env, config.container.allowHosts);
    removeEgress();
    const steps = [
      ["network", "create", "--internal", egress.network],
      ["run", "--detach", "--init", "--name", egress.proxy, "--user", `${uid}:${gid}`, "--cap-drop", "ALL",
        "--security-opt", "no-new-privileges", "--read-only", "--pids-limit", "64", "--memory", "256m",
        "--env", "FORCE_EGRESS_ALLOW=" + hosts.join(","), image, "node", "/opt/force/runtime/container/egress-proxy.js"],
      ["network", "connect", "--alias", EGRESS_ALIAS, egress.network, egress.proxy],
    ];
    for (const step of steps) {
      if (client.query(step, dockerEnv(io.env)).status !== 0) {
        removeEgress();
        return fail("Could not set up the provider network policy (docker " + step[0] + " failed).");
      }
    }
    io.stdout.write("Outbound HTTPS is limited to: " + hosts.join(", ") + "\n");
  }

  const before = gitGuard(repo);
  let code: number;
  try {
    code = await client.attach(dockerArgs, dockerEnv(io.env, envNames), name);
  } finally {
    // --rm removes a finished container; this covers a docker client that died first.
    client.query(["rm", "--force", name], dockerEnv(io.env));
    if (policy === "provider") removeEgress();
  }
  if (gitGuard(repo) !== before) {
    return fail("WARNING: .git, its config or its hooks changed during the container run. " +
      "Inspect them before running any Git command in " + repo + ".");
  }
  return code;
}
