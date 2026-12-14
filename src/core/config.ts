import { readFileSync } from "node:fs";
import { join } from "node:path";
import { forceHome } from "./paths.ts";

/**
 * User configuration: $FORCE_HOME/config.json (default ~/.force/config.json).
 * It is never read from a repository, so a project cannot widen its own permissions.
 * Anything unreadable or unrecognised is an error, never a silent default.
 */
export const EXECUTION_MODES = ["checked", "unattended", "container"] as const;
export type ExecutionMode = (typeof EXECUTION_MODES)[number];

export interface ForceConfig {
  mode: ExecutionMode | null;
  forward: string[];
  webTools: boolean;
  container: { image: string | null; network: string; allowHosts: string[]; memory: string; cpus: string };
  mcpServers: Record<string, { command: string; args: string[] }>;
}

const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
const MCP_SERVER_NAME = /^[A-Za-z0-9_-]{1,64}$/;
const MCP_COMMAND = /^[^\x00-\x1f\x7f]{1,4096}$/;
const HOSTNAME = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}$/i;

export class ConfigError extends Error {}

export function configPath(): string {
  return join(forceHome(), "config.json");
}

function section(value: unknown, name: string, keys: string[]): Record<string, unknown> {
  if (value === undefined) return {};
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new ConfigError(`${configPath()}: ${name} must be an object.`);
  }
  const unknown = Object.keys(value).filter((key) => !keys.includes(key));
  if (unknown.length) throw new ConfigError(`${configPath()}: unknown key ${name}.${unknown[0]}.`);
  return value as Record<string, unknown>;
}

function text(value: unknown, name: string, pattern: RegExp, fallback: string): string {
  if (value === undefined) return fallback;
  if (typeof value !== "string" || !pattern.test(value)) throw new ConfigError(`${configPath()}: invalid ${name}.`);
  return value;
}

export function envNames(value: unknown, source: string): string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || !value.every((name) => typeof name === "string" && ENV_NAME.test(name))) {
    throw new ConfigError(`${source} must be a list of environment variable names.`);
  }
  return value as string[];
}

function mcpServers(value: unknown): ForceConfig["mcpServers"] {
  const servers = section(value, "mcp", ["servers"]).servers;
  if (servers === undefined) return {};
  if (typeof servers !== "object" || servers === null || Array.isArray(servers)) {
    throw new ConfigError(`${configPath()}: mcp.servers must be an object.`);
  }
  const parsed: ForceConfig["mcpServers"] = {};
  for (const [name, raw] of Object.entries(servers)) {
    if (!MCP_SERVER_NAME.test(name)) {
      throw new ConfigError(`${configPath()}: invalid mcp.servers name ${JSON.stringify(name)}.`);
    }
    const entry = section(raw, `mcp.servers.${name}`, ["command", "args"]);
    if (typeof entry.command !== "string" || !MCP_COMMAND.test(entry.command)) {
      throw new ConfigError(`${configPath()}: invalid mcp.servers.${name}.command.`);
    }
    const args = entry.args ?? [];
    if (!Array.isArray(args) || !args.every((arg) => typeof arg === "string" && MCP_COMMAND.test(arg))) {
      throw new ConfigError(`${configPath()}: invalid mcp.servers.${name}.args.`);
    }
    parsed[name] = { command: entry.command, args: args as string[] };
  }
  return parsed;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): ForceConfig {
  let raw: unknown = {};
  try {
    raw = JSON.parse(readFileSync(configPath(), "utf8"));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
      throw new ConfigError(`${configPath()} could not be read as JSON: ${(error as Error).message}`);
    }
  }
  const root = section(raw, "config", ["execution", "env", "workers", "container", "mcp"]);
  const execution = section(root.execution, "execution", ["mode"]);
  const environment = section(root.env, "env", ["forward"]);
  const workers = section(root.workers, "workers", ["webTools"]);
  const container = section(root.container, "container", ["image", "network", "allowHosts", "memory", "cpus"]);
  if (execution.mode !== undefined && !EXECUTION_MODES.includes(execution.mode as ExecutionMode)) {
    throw new ConfigError(`${configPath()}: execution.mode must be one of ${EXECUTION_MODES.join(", ")}.`);
  }
  if (workers.webTools !== undefined && typeof workers.webTools !== "boolean") {
    throw new ConfigError(`${configPath()}: workers.webTools must be true or false.`);
  }
  const fromEnv = env.FORCE_ENV_FORWARD?.split(",").map((name) => name.trim()).filter(Boolean);
  const network = text(container.network, "container.network", /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/, "bridge");
  if (network === "host") throw new ConfigError(`${configPath()}: container.network "host" is not allowed.`);
  const allowHosts = container.allowHosts ?? [];
  if (!Array.isArray(allowHosts) || !allowHosts.every((host) => typeof host === "string" && HOSTNAME.test(host))) {
    throw new ConfigError(`${configPath()}: container.allowHosts must be a list of hostnames.`);
  }
  return {
    mode: (execution.mode as ExecutionMode | undefined) ?? null,
    forward: [...new Set([...envNames(environment.forward, `${configPath()}: env.forward`),
      ...envNames(fromEnv, "FORCE_ENV_FORWARD")])],
    webTools: workers.webTools === true,
    container: {
      image: container.image === undefined ? null
        : text(container.image, "container.image", /^[a-z0-9][A-Za-z0-9_./:@-]{0,200}$/, ""),
      network,
      allowHosts: allowHosts as string[],
      memory: text(container.memory, "container.memory", /^\d{1,6}[mg]$/i, "4g"),
      cpus: text(container.cpus, "container.cpus", /^\d{1,3}(\.\d{1,2})?$/, "2"),
    },
    mcpServers: mcpServers(root.mcp),
  };
}

/** Command-line flag, then FORCE_EXECUTION_MODE, then config.json, then "checked". */
export function executionMode(args: string[], env: NodeJS.ProcessEnv, config: ForceConfig): ExecutionMode {
  const flags = EXECUTION_MODES.filter((mode) => args.includes("--" + mode));
  if (flags.length > 1) throw new ConfigError("Choose only one of --checked, --unattended and --container.");
  if (flags.length === 1) return flags[0];
  const fromEnv = env.FORCE_EXECUTION_MODE;
  if (fromEnv !== undefined && fromEnv !== "") {
    if (!EXECUTION_MODES.includes(fromEnv as ExecutionMode)) {
      throw new ConfigError(`FORCE_EXECUTION_MODE must be one of ${EXECUTION_MODES.join(", ")}.`);
    }
    return fromEnv as ExecutionMode;
  }
  return config.mode ?? "checked";
}
