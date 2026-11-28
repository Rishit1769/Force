import { createHash } from "node:crypto";
import {
  chmodSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
  type Stats,
} from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { gatewayState } from "./gateway.ts";
import { pidAlive } from "../lock.ts";
import { forceHome } from "../paths.ts";
import { ConfigError, type ForceConfig } from "./config.ts";

const DISABLED_TOOLSETS =
  '["web", "browser", "code_execution", "vision", "image_gen", "tts", "delegation", "messaging", "cronjob", "homeassistant", "rl", "moa", "skills", "memory", "session_search"]';

const API_KEY_NAME = "OPENCODE_GO_API_KEY";
const API_KEY_LINE = API_KEY_NAME + "=";

export function projectHermesHome(id: string): string {
  return join(forceHome(), "hermes", "projects", id);
}

export interface RenderHermesConfigOptions {
  repo: string;
  id: string;
  cfg: ForceConfig;
}

function assertSafeRepo(repo: string): void {
  if (/[:"\n\\]/.test(repo)) {
    throw new Error(`repo path contains a forbidden character: ${JSON.stringify(repo)}`);
  }
}

export function renderHermesConfig(opts: RenderHermesConfigOptions): string {
  const { repo, id, cfg } = opts;
  assertSafeRepo(repo);

  const lines = [
    `# FORCE-managed Hermes home for project ${JSON.stringify(id)} (generated; any edit fails the isolation gate).`,
    "model:",
    '  provider: "opencode-go"',
    '  default: "deepseek-v4.1-flash"',
    "agent:",
    `  disabled_toolsets: ${DISABLED_TOOLSETS}`,
    "terminal:",
    '  backend: "docker"',
    '  cwd: "/workspace"',
    "  timeout: 300",
    '  home_mode: "profile"',
    `  docker_image: ${JSON.stringify(cfg.worker.image)}`,
    "  docker_mount_cwd_to_workspace: false",
    `  docker_volumes: ${JSON.stringify([
      repo + ":/workspace",
      join(repo, "dream_build.md") + ":/workspace/dream_build.md:ro",
      join(repo, ".git") + ":/workspace/.git:ro",
    ])}`,
    "  docker_run_as_host_user: true",
    "  docker_network: true",
    `  docker_extra_args: ["--network", ${JSON.stringify("force-int-" + id)}, "--pids-limit", ${JSON.stringify(String(cfg.worker.pids))}, "--security-opt", "no-new-privileges"]`,
    "  docker_forward_env: []",
    `  container_cpu: ${cfg.worker.cpus}`,
    `  container_memory: ${cfg.worker.memoryMb}`,
    "  container_persistent: false",
    "  lifetime_seconds: 300",
    "security:",
    "  allow_lazy_installs: false",
  ];
  return lines.join("\n") + "\n";
}

function readApiKeyLine(mainEnvFile: string): string {
  let text: string;
  try {
    text = readFileSync(mainEnvFile, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      throw new ConfigError("OPENCODE_GO_API_KEY missing");
    }
    throw error;
  }

  for (const rawLine of text.split("\n")) {
    const line = rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine;
    if (line.startsWith(API_KEY_LINE)) {
      const value = line.slice(API_KEY_LINE.length);
      if (value === "") break;
      return line;
    }
  }
  throw new ConfigError("OPENCODE_GO_API_KEY missing");
}

function lstatOrUndefined(path: string): Stats | undefined {
  try {
    return lstatSync(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

function assertNotSymlink(path: string, label: string): void {
  const stats = lstatOrUndefined(path);
  if (stats?.isSymbolicLink()) {
    throw new ConfigError(`refusing to write ${label}: path is a symlink`);
  }
}

export interface EnsureProjectHomeOptions {
  repo: string;
  id: string;
  cfg: ForceConfig;
  mainEnvFile?: string;
}

export interface ProjectHomeResult {
  home: string;
  configHash: string;
}

export function ensureProjectHome(opts: EnsureProjectHomeOptions): ProjectHomeResult {
  const home = projectHermesHome(opts.id);
  const configText = renderHermesConfig({ repo: opts.repo, id: opts.id, cfg: opts.cfg });
  const configPath = join(home, "config.yaml");
  const envPath = join(home, ".env");
  const mainEnvFile = opts.mainEnvFile ?? join(homedir(), ".hermes", ".env");

  // Read the key before any side effect so a missing key leaves nothing behind.
  const apiKeyLine = readApiKeyLine(mainEnvFile);

  const homeStats = lstatOrUndefined(home);
  if (homeStats?.isSymbolicLink()) {
    throw new ConfigError(`refusing to use ${home}: path is a symlink`);
  }
  if (homeStats !== undefined && !homeStats.isDirectory()) {
    throw new ConfigError(`refusing to use ${home}: not a directory`);
  }

  mkdirSync(home, { recursive: true, mode: 0o700 });
  chmodSync(home, 0o700);

  assertNotSymlink(configPath, "config.yaml");
  assertNotSymlink(envPath, ".env");

  let current: string | undefined;
  try {
    current = readFileSync(configPath, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  const existingGateway = gatewayState(home);
  if (existingGateway !== null && pidAlive(existingGateway.pid)) {
    let currentEnv: string;
    try {
      currentEnv = readFileSync(envPath, "utf8");
    } catch {
      throw new ConfigError("Live dedicated gateway credentials cannot be verified.");
    }
    if (current !== configText || currentEnv !== apiKeyLine + "\n") {
      throw new ConfigError("Live dedicated gateway configuration differs. Refusing to rewrite an active runtime.");
    }
    return { home, configHash: createHash("sha256").update(configText).digest("hex") };
  }
  if (current !== configText) {
    writeFileSync(configPath, configText, { mode: 0o600, flag: "w" });
    chmodSync(configPath, 0o600);
  }

  writeFileSync(envPath, apiKeyLine + "\n", { mode: 0o600, flag: "w" });
  chmodSync(envPath, 0o600);

  const configHash = createHash("sha256").update(configText).digest("hex");
  return { home, configHash };
}
