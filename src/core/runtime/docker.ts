import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { execFileSync } from "node:child_process";

/**
 * All docker access goes through argv arrays (never a shell) with an explicit
 * timeout. Binary override exists only so tests can point at a fake.
 */
export class DockerError extends Error {
  readonly stderr: string;

  constructor(message: string, stderr = "") {
    super(message);
    this.name = "DockerError";
    this.stderr = stderr;
  }
}

function dockerBin(): string {
  return process.env.FORCE_DOCKER || "docker";
}

function runDocker(args: string[], timeoutMs = 15000): string {
  try {
    return execFileSync(dockerBin(), args, {
      encoding: "utf8",
      timeout: timeoutMs,
      stdio: ["ignore", "pipe", "pipe"],
    });
  } catch (error) {
    const err = error as { stderr?: unknown; stdout?: unknown; message?: unknown };
    const stderr = String(err.stderr ?? "").slice(0, 300);
    const detail = stderr !== "" ? stderr : String(err.message ?? "docker failed").slice(0, 300);
    throw new DockerError(`docker ${args[0] ?? ""} failed: ${detail}`, stderr);
  }
}

export function dockerJson(args: string[], timeoutMs = 15000): unknown {
  const stdout = runDocker(args, timeoutMs);
  try {
    return JSON.parse(stdout);
  } catch {
    throw new DockerError(
      `docker ${args[0] ?? ""} returned invalid JSON`,
      stdout.slice(0, 300),
    );
  }
}

export function daemonOk(): boolean {
  try {
    // `docker info` exits 0 with an empty ServerVersion while Docker Desktop's
    // engine is still starting (or failed), so require a real version string.
    const version = runDocker(["info", "--format", "{{json .ServerVersion}}"]).trim();
    return /^"[0-9][^"]*"$/.test(version);
  } catch {
    return false;
  }
}

interface InspectImageEntry {
  Config?: { Labels?: Record<string, string> | null } | null;
}

export function imageOk(image: string): boolean {
  let parsed: unknown;
  try {
    parsed = dockerJson(["image", "inspect", image]);
  } catch {
    return false;
  }
  if (!Array.isArray(parsed) || parsed.length === 0) return false;
  const entry = parsed[0] as InspectImageEntry | undefined;
  return entry?.Config?.Labels?.["org.force.role"] === "worker";
}

export interface NetworkInfo {
  exists: boolean;
  internal: boolean;
}

interface InspectNetworkEntry {
  Internal?: unknown;
}

export function inspectNetwork(name: string): NetworkInfo {
  let parsed: unknown;
  try {
    parsed = dockerJson(["network", "inspect", name]);
  } catch {
    return { exists: false, internal: false };
  }
  if (!Array.isArray(parsed) || parsed.length === 0) {
    return { exists: false, internal: false };
  }
  return { exists: true, internal: (parsed[0] as InspectNetworkEntry)?.Internal === true };
}

export function ensureNetworks(id: string): void {
  const external = inspectNetwork("force-ext");
  if (!external.exists) {
    try {
      runDocker(["network", "create", "force-ext"]);
    } catch (error) {
      if (!inspectNetwork("force-ext").exists) throw error;
    }
  }

  const internalName = `force-int-${id}`;
  const internal = inspectNetwork(internalName);
  if (!internal.exists) {
    runDocker([
      "network",
      "create",
      "--internal",
      "--label",
      `org.force.project=${id}`,
      internalName,
    ]);
    return;
  }
  if (internal.internal !== true) {
    // Never "fix" silently: an internal network that lost --internal is a
    // security regression that a human must look at.
    throw new DockerError(`network ${internalName} exists but is not internal`);
  }
}

export interface ProxyInfo {
  running: boolean;
  readOnly: boolean;
  capDropAll: boolean;
  networks: string[];
  /** Aliases the container has on force-int-<id>. */
  aliases: string[];
  allowConnect: string[];
  sourceHash: string | null;
}

interface InspectContainerEntry {
  State?: { Running?: unknown } | null;
  HostConfig?: { ReadonlyRootfs?: unknown; CapDrop?: unknown } | null;
  Config?: { Env?: unknown; Labels?: Record<string, unknown> } | null;
  NetworkSettings?: { Networks?: Record<string, { Aliases?: unknown } | null> | null } | null;
}

const ALLOW_CONNECT_PREFIX = "ALLOW_CONNECT=";

export function inspectProxy(id: string): ProxyInfo | null {
  let parsed: unknown;
  try {
    parsed = dockerJson(["inspect", `force-proxy-${id}`]);
  } catch {
    return null;
  }
  if (!Array.isArray(parsed) || parsed.length === 0) return null;
  const entry = parsed[0] as InspectContainerEntry | undefined;
  if (entry === undefined) return null;

  const env = Array.isArray(entry.Config?.Env) ? (entry.Config?.Env as unknown[]) : [];
  const allowLine = env
    .map((value) => String(value))
    .find((value) => value.startsWith(ALLOW_CONNECT_PREFIX));
  const allowConnect = (allowLine ?? ALLOW_CONNECT_PREFIX)
    .slice(ALLOW_CONNECT_PREFIX.length)
    .split(",")
    .map((value) => value.trim())
    .filter((value) => value !== "");

  const networkMap = entry.NetworkSettings?.Networks ?? {};
  const networks = Object.keys(networkMap);
  const internal = networkMap[`force-int-${id}`];
  const aliases = Array.isArray(internal?.Aliases)
    ? (internal?.Aliases as unknown[]).map((value) => String(value))
    : [];

  const capDrop = Array.isArray(entry.HostConfig?.CapDrop)
    ? (entry.HostConfig?.CapDrop as unknown[]).map((value) => String(value).toUpperCase())
    : [];

  return {
    running: entry.State?.Running === true,
    readOnly: entry.HostConfig?.ReadonlyRootfs === true,
    capDropAll: capDrop.includes("ALL"),
    networks,
    aliases,
    allowConnect,
    sourceHash: typeof entry.Config?.Labels?.["org.force.proxy.source"] === "string" ? entry.Config.Labels["org.force.proxy.source"] : null,
  };
}

const ALLOW_ENTRY_RE = /^[a-z0-9.-]+$/;

export interface EnsureProxyOptions {
  id: string;
  allowConnect: string[];
  proxyDir: string;
  logDir: string;
  image: string;
}

export function ensureProxy(opts: EnsureProxyOptions): void {
  const { id, allowConnect, proxyDir, logDir, image } = opts;
  for (const entry of allowConnect) {
    if (!ALLOW_ENTRY_RE.test(entry)) {
      throw new DockerError(`invalid allowConnect entry: ${JSON.stringify(entry)}`);
    }
  }

  const name = `force-proxy-${id}`;
  const csv = allowConnect.join(",");
  const sourceHash = createHash("sha256").update(readFileSync(join(proxyDir, "egress-proxy.js"))).digest("hex");
  const existing = inspectProxy(id);
  const keep =
    existing !== null &&
    existing.running &&
    existing.sourceHash === sourceHash &&
    existing.allowConnect.join(",") === csv;

  if (!keep) {
    if (existing !== null) {
      runDocker(["rm", "-f", name]);
    }
    runDocker([
      "run",
      "-d",
      "--name",
      name,
      "--restart",
      "unless-stopped",
      "--network",
      "force-ext",
      "--cap-drop",
      "ALL",
      "--security-opt",
      "no-new-privileges",
      "--read-only",
      "--user",
      "1000:1000",
      "--memory",
      "128m",
      "--cpus",
      "0.5",
      "--pids-limit",
      "64",
      "-e",
      `${ALLOW_CONNECT_PREFIX}${csv}`,
      "-e",
      `LOG_NAME=${id}`,
      "-v",
      `${proxyDir}:/p:ro`,
      "-v",
      `${logDir}:/log`,
      "--label",
      "org.force.role=proxy",
      "--label",
      "org.force.proxy.source=" + sourceHash,
      "--label",
      `org.force.project=${id}`,
      image,
      "node",
      "/p/egress-proxy.js",
    ]);
    runDocker([
      "network",
      "connect",
      "--alias",
      "force-proxy",
      `force-int-${id}`,
      name,
    ]);
  }
}

/**
 * Docker's label filter is not set on Hermes' worker containers, so we count
 * containers created from the worker image. Proxy containers use the same
 * image, so their names are filtered out explicitly.
 */
export function countWorkerContainers(image = "force-worker:1"): number {
  let stdout: string;
  try {
    stdout = runDocker([
      "ps",
      "--filter",
      `ancestor=${image}`,
      "--format",
      "{{.ID}} {{.Names}}",
    ]);
  } catch {
    return Number.POSITIVE_INFINITY;
  }
  let count = 0;
  for (const line of stdout.split("\n")) {
    const trimmed = line.trim();
    if (trimmed === "") continue;
    const fields = trimmed.split(/\s+/);
    const names = fields.slice(1).join(" ");
    if (names.split(",").some((n) => n.startsWith("force-proxy-"))) continue;
    count += 1;
  }
  return count;
}
