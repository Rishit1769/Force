import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { forceHome } from "../paths.ts";

export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ConfigError";
  }
}

export interface WorkerConfig {
  cpus: number;
  memoryMb: number;
  pids: number;
  maxConcurrent: number;
  image: string;
}

export interface OrchestratorConfig {
  allowDomains: string[];
}

export interface ForceConfig {
  worker: WorkerConfig;
  orchestrator: OrchestratorConfig;
}

const DEFAULTS: ForceConfig = {
  worker: { cpus: 2, memoryMb: 2048, pids: 512, maxConcurrent: 3, image: "force-worker:1" },
  orchestrator: { allowDomains: [] },
};

const IMAGE_RE = /^[a-z0-9._/-]+:[A-Za-z0-9._-]+$/;
const DOMAIN_RE = /^[a-z0-9.-]+$/;

function asObject(value: unknown, key: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new ConfigError(`${key} must be an object`);
  }
  return value as Record<string, unknown>;
}

function intInRange(value: unknown, key: string, min: number, max: number): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < min || value > max) {
    throw new ConfigError(`${key} must be an integer between ${min} and ${max}`);
  }
  return value;
}

function imageValue(value: unknown): string {
  if (typeof value !== "string" || !IMAGE_RE.test(value)) {
    throw new ConfigError(`worker.image must match ${IMAGE_RE}`);
  }
  return value;
}

export function loadForceConfig(home: string = forceHome()): ForceConfig {
  const file = join(home, "config.json");
  let raw: unknown = {};
  if (existsSync(file)) {
    try {
      raw = JSON.parse(readFileSync(file, "utf8"));
    } catch {
      throw new ConfigError("config.json is not valid JSON");
    }
  }
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    throw new ConfigError("config.json must contain a JSON object");
  }
  const top = raw as Record<string, unknown>;
  const workerRaw = top.worker === undefined ? {} : asObject(top.worker, "worker");
  const orchRaw = top.orchestrator === undefined ? {} : asObject(top.orchestrator, "orchestrator");

  const worker: WorkerConfig = {
    cpus:
      workerRaw.cpus === undefined
        ? DEFAULTS.worker.cpus
        : intInRange(workerRaw.cpus, "worker.cpus", 1, 8),
    memoryMb:
      workerRaw.memoryMb === undefined
        ? DEFAULTS.worker.memoryMb
        : intInRange(workerRaw.memoryMb, "worker.memoryMb", 512, 8192),
    pids:
      workerRaw.pids === undefined
        ? DEFAULTS.worker.pids
        : intInRange(workerRaw.pids, "worker.pids", 64, 4096),
    maxConcurrent:
      workerRaw.maxConcurrent === undefined
        ? DEFAULTS.worker.maxConcurrent
        : intInRange(workerRaw.maxConcurrent, "worker.maxConcurrent", 1, 8),
    image: workerRaw.image === undefined ? DEFAULTS.worker.image : imageValue(workerRaw.image),
  };

  let allowDomains: string[] = [...DEFAULTS.orchestrator.allowDomains];
  if (orchRaw.allowDomains !== undefined) {
    if (!Array.isArray(orchRaw.allowDomains)) {
      throw new ConfigError("orchestrator.allowDomains must be an array");
    }
    allowDomains = orchRaw.allowDomains.map((domain, index) => {
      if (typeof domain !== "string" || !DOMAIN_RE.test(domain)) {
        throw new ConfigError(
          `orchestrator.allowDomains[${index}] must match ${DOMAIN_RE}`,
        );
      }
      return domain;
    });
  }

  return { worker, orchestrator: { allowDomains } };
}
