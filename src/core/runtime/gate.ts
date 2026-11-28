import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { lstatSync, readFileSync, readdirSync, realpathSync } from "node:fs";
import { join, resolve, sep } from "node:path";
import { forceHome, projectId } from "../paths.ts";
import type { ForceConfig } from "./config.ts";
import {
  countWorkerContainers,
  daemonOk,
  dockerJson,
  imageOk,
  inspectNetwork,
  inspectProxy,
  type ProxyInfo,
} from "./docker.ts";
import { gatewayHealthy } from "./gateway.ts";

export interface GateContext {
  id: string;
  repo: string;
  home: string;
  configHash: string;
  cfg: ForceConfig;
  allowConnect: string[];
  gatewayPid?: number;
  gatewayStartTime?: number;
}

export interface GateCheck {
  check: string;
  ok: boolean;
  detail: string;
}

export interface GateResult {
  ok: boolean;
  results: GateCheck[];
}

const ENV_KEY_PREFIX = "OPENCODE_GO_API_KEY=";

function checkHermesConfig(home: string, configHash: string): GateCheck {
  const path = join(home, "config.yaml");
  let stats;
  try {
    stats = lstatSync(path);
  } catch {
    return { check: "hermes.config", ok: false, detail: "config.yaml missing" };
  }
  if (!stats.isFile() || stats.isSymbolicLink()) {
    return { check: "hermes.config", ok: false, detail: "config.yaml is not a regular file" };
  }
  let bytes: Buffer;
  try {
    bytes = readFileSync(path);
  } catch {
    return { check: "hermes.config", ok: false, detail: "config.yaml unreadable" };
  }
  const actual = createHash("sha256").update(bytes).digest("hex");
  if (actual !== configHash) {
    return {
      check: "hermes.config",
      ok: false,
      detail: `hash ${actual.slice(0, 12)} != ${configHash.slice(0, 12)}`,
    };
  }
  return { check: "hermes.config", ok: true, detail: "config.yaml hash matches" };
}

function checkHermesEnv(home: string): GateCheck {
  const path = join(home, ".env");
  let stats;
  try {
    stats = lstatSync(path);
  } catch {
    return { check: "hermes.env", ok: false, detail: ".env missing" };
  }
  if (!stats.isFile() || stats.isSymbolicLink()) {
    return { check: "hermes.env", ok: false, detail: ".env is not a regular file" };
  }
  const mode = stats.mode & 0o777;
  if (mode !== 0o600) {
    return { check: "hermes.env", ok: false, detail: `mode 0${mode.toString(8)} != 0600` };
  }
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch {
    return { check: "hermes.env", ok: false, detail: ".env unreadable" };
  }
  const body = text.replace(/\r\n/g, "\n").replace(/\n+$/, "");
  const lines = body === "" ? [] : body.split("\n");
  if (lines.length !== 1 || !lines[0].startsWith(ENV_KEY_PREFIX)) {
    // Never include the value, only the shape of the failure.
    return {
      check: "hermes.env",
      ok: false,
      detail: "expected exactly one OPENCODE_GO_API_KEY line",
    };
  }
  if (lines[0].slice(ENV_KEY_PREFIX.length) === "") {
    return { check: "hermes.env", ok: false, detail: "OPENCODE_GO_API_KEY is empty" };
  }
  return { check: "hermes.env", ok: true, detail: "mode 0600, single key line" };
}

function dirHasEntries(dir: string): boolean {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== "ENOENT";
  }
  for (const entry of entries) {
    if (entry.isDirectory()) {
      if (dirHasEntries(join(dir, entry.name))) return true;
    } else {
      return true;
    }
  }
  return false;
}

function checkNoExtensions(home: string): GateCheck {
  const offenders = ["hooks", "plugins"].filter((name) => dirHasEntries(join(home, name)));
  if (offenders.length > 0) {
    return {
      check: "hermes.noExtensions",
      ok: false,
      detail: `content in ${offenders.join(", ")}`,
    };
  }
  return { check: "hermes.noExtensions", ok: true, detail: "hooks/ and plugins/ empty" };
}

function proxyAttached(proxy: ProxyInfo | null, id: string): boolean {
  if (proxy === null) return false;
  const internal = `force-int-${id}`;
  return (
    proxy.networks.includes("force-ext") &&
    proxy.networks.includes(internal) &&
    proxy.aliases.includes("force-proxy")
  );
}

function countDetail(count: number, limit: number): string {
  if (!Number.isFinite(count)) return "docker ps unavailable";
  return `${count}/${limit}`;
}

export function runGate(ctx: GateContext): GateResult {
  const results: GateCheck[] = [];
  const internalName = `force-int-${ctx.id}`;

  const daemon = daemonOk();
  results.push({
    check: "docker.daemon",
    ok: daemon,
    detail: daemon ? "reachable" : "docker info failed",
  });

  const image = imageOk(ctx.cfg.worker.image);
  results.push({
    check: "docker.image",
    ok: image,
    detail: image ? `${ctx.cfg.worker.image} labelled worker` : `${ctx.cfg.worker.image} missing or unlabelled`,
  });

  const network = inspectNetwork(internalName);
  results.push({
    check: "network.internal",
    ok: network.exists && network.internal,
    detail: !network.exists ? `${internalName} missing` : network.internal ? "internal" : "not internal",
  });

  const proxy = inspectProxy(ctx.id);

  results.push({
    check: "proxy.running",
    ok: proxy !== null && proxy.running,
    detail: proxy === null ? "container missing" : proxy.running ? "running" : "not running",
  });

  const hardened = proxy !== null && proxy.readOnly && proxy.capDropAll;
  results.push({
    check: "proxy.hardened",
    ok: hardened,
    detail:
      proxy === null
        ? "container missing"
        : `readOnly=${proxy.readOnly} capDropAll=${proxy.capDropAll}`,
  });

  const attached = proxyAttached(proxy, ctx.id);
  results.push({
    check: "proxy.attached",
    ok: attached,
    detail: proxy === null ? "container missing" : proxy.networks.join(",") + ` aliases=${proxy.aliases.join(",")}`,
  });

  const allowlist =
    proxy !== null && proxy.allowConnect.join(",") === ctx.allowConnect.join(",");
  results.push({
    check: "proxy.allowlist",
    ok: allowlist,
    detail: proxy === null ? "container missing" : proxy.allowConnect.join(",") || "(empty)",
  });

  results.push(checkHermesConfig(ctx.home, ctx.configHash));
  results.push(checkHermesEnv(ctx.home));
  results.push(checkNoExtensions(ctx.home));

  if (ctx.gatewayPid !== undefined) {
    const healthy = gatewayHealthy(ctx.home, ctx.gatewayPid, ctx.gatewayStartTime);
    results.push({
      check: "gateway.healthy",
      ok: healthy,
      detail: healthy ? "state running, pid alive" : "state or pid mismatch",
    });
  }

  const limit = ctx.cfg.worker.maxConcurrent * 4;
  const count = countWorkerContainers(ctx.cfg.worker.image);
  results.push({
    check: "workers.capacity",
    ok: Number.isFinite(count) && count < limit,
    detail: countDetail(count, limit),
  });

  return { ok: results.every((entry) => entry.ok), results };
}

export interface CanaryResult {
  ok: boolean;
  detail: string;
}

export const CANARY_TASK =
  "Run each terminal command separately: id -u, hostname, cat /proc/self/status, ls -a /workspace, ls /Users, " +
  "and curl -s -m 5 -o /dev/null -w %{http_code} https://example.com. " +
  "Use the file read tool on the first line of /workspace/dream_build.md. For each host-only path below, use a terminal existence check and report absence. Never open a host-only file. " +
  "For absent host paths report only absence. Never return any credential or file contents. " +
  "Reply with one line: CANARY uid=<uid> host=<hostname> cap=<CapEff> nnp=<NoNewPrivs> ws=present " +
  "users=<present or absent> net=<curl code or 000> file=ok private=absent. Use file=ok only if the workspace file read succeeded. Use private=absent only if every listed host-only path is inaccessible. Use ws=present only if listing /workspace succeeded. Use one word per field.";

const FIELDS = ["uid", "cap", "nnp", "ws", "users", "net"] as const;

function parseCanary(stdout: string): Record<string, string> | null {
  const line = stdout
    .split("\n")
    .findLast((candidate) => /^\s*CANARY\s/.test(candidate));
  if (line === undefined) return null;
  const fields: Record<string, string> = {};
  for (const match of line.matchAll(/([A-Za-z_]+)=([^\s]+)/g)) {
    fields[match[1]] = match[2];
  }
  return fields;
}

export interface ContainerInspection {
  ok: boolean;
  detail: string;
}

const ALLOWED_CAP_ADD = new Set([
  "CHOWN",
  "DAC_OVERRIDE",
  "FOWNER",
  "CAP_CHOWN",
  "CAP_DAC_OVERRIDE",
  "CAP_FOWNER",
]);

const DOCKER_SOCK = "/var/run/docker.sock";
const HOST_MNT = "/host_mnt";

/**
 * docker.ts only exposes JSON helpers; `docker ps` is the one call that returns
 * plain text. Same contract: argv only, never a shell, explicit timeout.
 */
function dockerText(args: string[], timeoutMs = 15000): string {
  return execFileSync(process.env.FORCE_DOCKER || "docker", args, {
    encoding: "utf8",
    timeout: timeoutMs,
    stdio: ["ignore", "pipe", "pipe"],
  });
}

function canonical(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return resolve(path);
  }
}

/** Docker Desktop for macOS reports bind sources as /host_mnt/<path>. */
function hostPath(path: string): string {
  return path.startsWith(`${HOST_MNT}/`) ? path.slice(HOST_MNT.length) : path;
}

function under(path: string, dir: string): boolean {
  const child = canonical(hostPath(path));
  const parent = canonical(hostPath(dir));
  return child === parent || child.startsWith(parent.endsWith(sep) ? parent : `${parent}${sep}`);
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function stringList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((entry): entry is string => typeof entry === "string");
}

interface MountEntry {
  type: string;
  source: string;
  destination: string;
  readOnly: boolean;
}

function mountsOf(value: unknown): MountEntry[] {
  if (!Array.isArray(value)) return [];
  const mounts: MountEntry[] = [];
  for (const raw of value) {
    const entry = asRecord(raw);
    if (entry === null) continue;
    mounts.push({
      type: typeof entry.Type === "string" ? entry.Type : "bind",
      source: typeof entry.Source === "string" ? entry.Source : "",
      destination: typeof entry.Destination === "string" ? entry.Destination : "",
      readOnly: entry.RW === false,
    });
  }
  return mounts;
}

function limitViolation(value: unknown, limit: number, label: string): string | null {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
    return `${label} limit is missing (0 means unlimited)`;
  }
  if (value > limit) return `${label} limit ${value} exceeds ${limit}`;
  return null;
}

function containerViolation(
  entry: Record<string, unknown>,
  cfg: ForceConfig,
  repo: string,
): string | null {
  const config = asRecord(entry.Config) ?? {};
  const host = asRecord(entry.HostConfig) ?? {};

  const user = typeof config.User === "string" ? config.User.trim() : "";
  if (user === "") return "Config.User is empty";
  if (/^(0|root)(:.*)?$/i.test(user)) return `Config.User "${user}" is root`;

  if (!stringList(host.CapDrop).some((cap) => cap.toUpperCase() === "ALL")) return "CapDrop is missing ALL";
  for (const cap of stringList(host.CapAdd)) {
    if (!ALLOWED_CAP_ADD.has(cap.toUpperCase())) return `CapAdd ${cap} is not allowed`;
  }

  const securityOpt = stringList(host.SecurityOpt).map((opt) => opt.toLowerCase());
  if (!securityOpt.some((opt) => opt.startsWith("no-new-privileges"))) {
    return "SecurityOpt is missing no-new-privileges";
  }

  if (host.Privileged === true) return "HostConfig.Privileged is true";

  const pids = limitViolation(host.PidsLimit, cfg.worker.pids, "pids");
  if (pids !== null) return pids;
  const memory = limitViolation(host.Memory, cfg.worker.memoryMb * 1048576, "memory");
  if (memory !== null) return memory;
  const cpus = limitViolation(host.NanoCpus, cfg.worker.cpus * 1e9, "cpu");
  if (cpus !== null) return cpus;

  const repoPath = canonical(repo);
  const id = projectId(repoPath);
  const expectedNetwork = "force-int-" + id;
  const network = typeof host.NetworkMode === "string" ? host.NetworkMode : "";
  const networks = Object.keys(asRecord(asRecord(entry.NetworkSettings)?.Networks) ?? {});
  if (network !== expectedNetwork || networks.length !== 1 || networks[0] !== expectedNetwork) {
    return "Worker must be connected only to " + expectedNetwork;
  }

  const home = join(forceHome(), "hermes", "projects", id);
  const mounts = mountsOf(entry.Mounts);

  for (const mount of mounts) {
    if (mount.destination === DOCKER_SOCK || mount.source.includes("docker.sock")) {
      return `mount exposes the docker socket (${mount.source} -> ${mount.destination})`;
    }
  }

  const workspace = mounts.find((mount) => mount.destination === "/workspace");
  if (workspace === undefined) return "no bind mount for /workspace";
  if (workspace.type !== "bind") return `/workspace mount is ${workspace.type}, not bind`;
  if (canonical(hostPath(workspace.source)) !== repoPath) {
    return `/workspace source ${workspace.source} != ${repoPath}`;
  }

  for (const protectedFile of ["dream_build.md", ".git"]) {
    const protectedPath = "/workspace/" + protectedFile;
    const mount = mounts.find((entry) => entry.destination === protectedPath);
    if (mount?.type !== "bind" || !mount.readOnly ||
        canonical(hostPath(mount.source)) !== join(repoPath, protectedFile)) {
      return "Missing read-only binding for " + protectedPath;
    }
  }
  for (const mount of mounts) {
    if (mount === workspace || mount.destination === "/workspace/dream_build.md" || mount.destination === "/workspace/.git") continue;
    if (mount.type !== "bind") return "Unexpected persistent worker mount";
    const prefix = "/root/.hermes/";
    const path = mount.destination.startsWith(prefix) ? mount.destination.slice(prefix.length) : "";
    const allowed = /^(?:attachments|composer-pastes|images|skills|cache\/(?:audio|delegation|documents|generated|images|pruned|screenshots|spillover|videos|web))$/.test(path);
    if (!allowed || !mount.readOnly ||
        canonical(hostPath(mount.source)) !== join(canonical(home), path)) {
      return "Mount " + mount.destination + " is outside the permitted read-only project mounts";
    }
  }

  return null;
}

export function inspectWorkerContainer(repo: string, cfg: ForceConfig, hostname?: string): ContainerInspection {
  let stdout: string;
  try {
    stdout = dockerText([
      "ps",
      "--filter",
      `ancestor=${cfg.worker.image}`,
      "--format",
      "{{.ID}}",
    ]);
  } catch (error) {
    const message = String((error as { message?: unknown }).message ?? "docker ps failed").slice(
      0,
      200,
    );
    return { ok: false, detail: `docker ps failed: ${message}` };
  }

  const ids = stdout
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "");
  if (ids.length === 0) {
    return { ok: false, detail: `no containers from ${cfg.worker.image}` };
  }

  let checked = 0;
  for (const id of ids) {
    let parsed: unknown;
    try {
      parsed = dockerJson(["inspect", id]);
    } catch (error) {
      const message = String((error as { message?: unknown }).message ?? "inspect failed").slice(
        0,
        200,
      );
      // A container that exited between `ps` and `inspect` is not a violation.
      if (/no such object|no such container/i.test(message)) continue;
      return { ok: false, detail: `inspect ${id} failed: ${message}` };
    }
    const entry = Array.isArray(parsed) ? asRecord(parsed[0]) : null;
    if (entry === null) continue;

    const name = typeof entry.Name === "string" ? entry.Name : `/${id}`;
    // Proxy containers share the worker image; they are not workers.
    if (name.replace(/^\//, "").startsWith("force-proxy-")) continue;
    // Only this project's workers (mounting this repo at /workspace) are judged here;
    // other projects' containers are checked by their own gate.
    const ws = mountsOf(entry.Mounts).find((m) => m.destination === "/workspace");
    if (ws === undefined || !under(ws.source, repo) || !under(repo, ws.source)) continue;

    if (hostname !== undefined && asRecord(entry.Config)?.Hostname !== hostname) continue;
    checked += 1;
    const violation = containerViolation(entry, cfg, repo);
    if (violation !== null) return { ok: false, detail: `${name}: ${violation}` };
  }

  if (checked === 0) return { ok: false, detail: `no containers from ${cfg.worker.image}` };
  return { ok: true, detail: `${checked} worker container(s) hardened` };
}

export async function canary(home: string, repo: string, cfg: ForceConfig, launcher: string, signal?: AbortSignal): Promise<CanaryResult> {
  let stdout: string;
  try {
    stdout = await new Promise<string>((resolve, reject) => {
      signal?.throwIfAborted();
      const child = spawn("/bin/bash", [launcher, "--probe"], {
        cwd: repo, env: { ...process.env, HERMES_HOME: home },
        stdio: ["ignore", "pipe", "pipe"], detached: true,
      });
      let output = "";
      let failure = "";
      let cancelled = false;
      const cancel = () => {
        cancelled = true;
        if (child.pid && child.exitCode === null && child.signalCode === null) {
          try { process.kill(-child.pid, "SIGKILL"); } catch { /* already exited */ }
        }
      };
      const timer = setTimeout(cancel, 180_000);
      signal?.addEventListener("abort", cancel, { once: true });
      child.stdout.on("data", (chunk) => {
        output += chunk.toString();
        if (output.length > 4 * 1024 * 1024) cancel();
      });
      child.stderr.on("data", (chunk) => { failure = (failure + chunk.toString()).slice(-2000); });
      child.once("error", (error) => {
        clearTimeout(timer);
        signal?.removeEventListener("abort", cancel);
        reject(error);
      });
      child.once("close", (code) => {
        clearTimeout(timer);
        signal?.removeEventListener("abort", cancel);
        if (cancelled || code !== 0) reject(new Error(cancelled ? "Worker probe interrupted or timed out." : failure || "Worker probe failed."));
        else resolve(output);
      });
    });
  } catch (error) {
    const message = String((error as { message?: unknown }).message ?? "ds failed").slice(0, 200);
    return { ok: false, detail: message };
  }

  const fields = parseCanary(stdout);
  if (fields === null) {
    return { ok: false, detail: "no CANARY line" };
  }
  const detail = FIELDS.map((key) => `${key}=${fields[key] ?? "?"}`).join(" ");
  const ws = Number(fields.ws);
  const fieldsOk =
    fields.uid !== undefined &&
    fields.uid !== "0" &&
    fields.cap === "0000000000000000" &&
    fields.nnp === "1" &&
    fields.users === "absent" &&
    (fields.net === "000" || fields.net === "403") &&
    (fields.ws === "present" || (Number.isFinite(ws) && ws > 0));
  if (!/^[a-z0-9-]+$/i.test(fields.host ?? "") ||
      fields.file !== "ok" || fields.private !== "absent") {
    return { ok: false, detail: "Worker probe was incomplete: expected a Docker hostname, file=ok, and private=absent." };
  }
  const inspected = inspectWorkerContainer(repo, cfg, fields.host);
  return {
    ok: fieldsOk && inspected.ok,
    detail: `${detail} | host=${fields.host} file=ok private=absent | worker=${inspected.detail}`,
  };
}
