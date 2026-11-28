import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { pidAlive } from "../lock.ts";
import type { Project, Registry } from "../registry.ts";
import { daemonOk, imageOk, inspectNetwork, inspectProxy, type ProxyInfo } from "../runtime/docker.ts";
import { srcAvailable, type Src } from "./hermes.ts";

const VERSION_TIMEOUT_MS = 5000;
const WORKER_IMAGE = "force-worker:1";

export interface BinaryVersion {
  name: string;
  version: string | null;
}

export interface GatewayView {
  present: boolean;
  state: string | null;
}

export interface ProjectHealth {
  id: string;
  name: string;
  network: { exists: boolean; internal: boolean } | null;
  proxy: ProxyInfo | null;
  gateway: GatewayView;
  staleLocks: { projectId: string; pid: number; acquiredAt: string }[];
}

export interface CollectorErrorView {
  source: string;
  message: string;
  at: string;
}

export interface HealthData {
  versions: BinaryVersion[];
  docker: { daemon: boolean; workerImage: boolean };
  mainEnvPresent: boolean;
  forceDbSize: number | null;
  staleLocks: { projectId: string; pid: number; acquiredAt: string }[];
  collectorErrors: CollectorErrorView[];
  projects: ProjectHealth[];
}

function versionOf(bin: string): string | null {
  try {
    const out = execFileSync(bin, ["--version"], {
      encoding: "utf8",
      timeout: VERSION_TIMEOUT_MS,
      stdio: ["ignore", "pipe", "pipe"],
    });
    const line = out.split("\n").map((part) => part.trim()).find((part) => part !== "");
    return line === undefined ? null : line.slice(0, 200);
  } catch {
    return null;
  }
}

function gatewayView(forceHome: string, projectId: string): GatewayView {
  const file = join(forceHome, "hermes", "projects", projectId, "gateway_state.json");
  if (!existsSync(file)) return { present: false, state: null };
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8")) as { gateway_state?: unknown };
    return {
      present: true,
      state: typeof parsed.gateway_state === "string" ? parsed.gateway_state : null,
    };
  } catch {
    return { present: true, state: null };
  }
}

function staleLocks(
  reg: Registry | null,
): { projectId: string; pid: number; acquiredAt: string }[] {
  if (reg === null) return [];
  try {
    const rows = reg
      .prepare(
        `SELECT project_id AS projectId, pid, acquired_at AS acquiredAt FROM locks ORDER BY acquired_at`,
      )
      .all() as { projectId: string; pid: number; acquiredAt: string }[];
    return rows.filter((row) => !pidAlive(row.pid));
  } catch {
    return [];
  }
}

function collectorErrors(reg: Registry | null): CollectorErrorView[] {
  if (reg === null) return [];
  try {
    return reg
      .prepare(
        `SELECT source, message, at FROM collector_errors ORDER BY id DESC LIMIT 20`,
      )
      .all() as CollectorErrorView[];
  } catch {
    return [];
  }
}

/**
 * System health from real commands and read-only state. Every command runs
 * with a fixed argv and a 5 s timeout; nothing is inferred.
 */
export function systemHealth(options: {
  forceHome: string;
  registry: Registry | null;
  projects: Project[];
}): Src<HealthData> {
  const { forceHome, registry, projects } = options;
  const projected = projects.map((project) => ({
    id: project.id,
    name: project.name,
    network: inspectNetwork(`force-int-${project.id}`),
    proxy: inspectProxy(project.id),
    gateway: gatewayView(forceHome, project.id),
    staleLocks: staleLocks(registry).filter((lock) => lock.projectId === project.id),
  }));

  let forceDbSize: number | null = null;
  try {
    forceDbSize = statSync(join(forceHome, "force.db")).size;
  } catch {
    forceDbSize = null;
  }

  return srcAvailable<HealthData>(
    {
      versions: ["claude", "codex", "hermes", "node", "git", "docker"].map((name) => ({
        name,
        version: versionOf(name),
      })),
      docker: { daemon: daemonOk(), workerImage: imageOk(WORKER_IMAGE) },
      mainEnvPresent: existsSync(join(homedir(), ".hermes", ".env")),
      forceDbSize,
      staleLocks: staleLocks(registry),
      collectorErrors: collectorErrors(registry),
      projects: projected,
    },
    new Date().toISOString(),
  );
}
