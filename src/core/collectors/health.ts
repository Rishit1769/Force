import { execFileSync } from "node:child_process";
import { existsSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { pidAlive } from "../lock.ts";
import type { Project, Registry } from "../registry.ts";
import { srcAvailable, type Src } from "./hermes.ts";

const VERSION_TIMEOUT_MS = 5000;

export interface BinaryVersion {
  name: string;
  version: string | null;
}

export interface ProjectHealth {
  id: string;
  name: string;
  execution: "local host";
  staleLocks: { projectId: string; pid: number; acquiredAt: string }[];
}

export interface CollectorErrorView {
  source: string;
  message: string;
  at: string;
}

export interface HealthData {
  versions: BinaryVersion[];
  execution: "local host";
  isolation: false;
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
    execution: "local host" as const,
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
      versions: ["claude", "codex", "hermes", "node", "git"].map((name) => ({
        name,
        version: versionOf(name),
      })),
      execution: "local host",
      isolation: false,
      mainEnvPresent: existsSync(join(homedir(), ".hermes", ".env")),
      forceDbSize,
      staleLocks: staleLocks(registry),
      collectorErrors: collectorErrors(registry),
      projects: projected,
    },
    new Date().toISOString(),
  );
}
