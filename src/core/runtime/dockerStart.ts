import { execFileSync } from "node:child_process";
import { daemonOk as dockerDaemonOk } from "./docker.ts";

const DEFAULT_TIMEOUT_MS = 180_000;
const MIN_TIMEOUT_MS = 10_000;
const MAX_TIMEOUT_MS = 900_000;
const DEFAULT_POLL_MS = 2000;

export interface EnsureDockerOptions {
  timeoutMs?: number;
  pollMs?: number;
  platform?: NodeJS.Platform;
  daemonOk?: () => boolean;
  launch?: () => void;
  sleep?: (ms: number) => Promise<void>;
  log?: (s: string) => void;
}

export interface EnsureDockerResult {
  ok: boolean;
  started: boolean;
  waitedMs: number;
  detail: string;
}

function clip(value: string, max = 300): string {
  return value.length <= max ? value : `${value.slice(0, max - 1)}…`;
}

/** Explicit timeouts are honoured as given; the env-derived default is clamped. */
function defaultTimeoutMs(): number {
  const raw = process.env.FORCE_DOCKER_START_TIMEOUT_SEC;
  if (raw === undefined || raw.trim() === "") return DEFAULT_TIMEOUT_MS;
  const seconds = Number(raw.trim());
  if (!Number.isFinite(seconds) || seconds <= 0) return DEFAULT_TIMEOUT_MS;
  return Math.min(MAX_TIMEOUT_MS, Math.max(MIN_TIMEOUT_MS, Math.round(seconds * 1000)));
}

/** `open -g -a Docker` via argv only (no shell); `-g` keeps the app in the background. */
function launchDockerDesktop(): void {
  execFileSync("open", ["-g", "-a", "Docker"], {
    stdio: "ignore",
    timeout: 15_000,
  });
}

/**
 * Wait until the Docker engine answers `docker info`, requiring two consecutive
 * successes after launch so a half-started Desktop is not mistaken for ready.
 * Never stops Docker: the daemon is shared by every project.
 */
export async function ensureDockerRunning(
  opts: EnsureDockerOptions = {},
): Promise<EnsureDockerResult> {
  const timeoutMs = opts.timeoutMs ?? defaultTimeoutMs();
  const pollMs = Math.max(1, opts.pollMs ?? DEFAULT_POLL_MS);
  const platform = opts.platform ?? process.platform;
  const daemonOk = opts.daemonOk ?? dockerDaemonOk;
  const launch = opts.launch ?? launchDockerDesktop;
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const log = opts.log ?? (() => {});

  const probe = (): boolean => {
    try {
      return daemonOk();
    } catch {
      return false;
    }
  };

  if (probe()) {
    return { ok: true, started: false, waitedMs: 0, detail: "already running" };
  }

  if (platform !== "darwin") {
    return {
      ok: false,
      started: false,
      waitedMs: 0,
      detail: "Docker is not running and automatic start is only supported on macOS.",
    };
  }

  log("Docker is not running; starting Docker Desktop…");
  try {
    launch();
  } catch (error) {
    const detail = clip(error instanceof Error ? error.message : String(error));
    return { ok: false, started: false, waitedMs: 0, detail };
  }

  let waitedMs = 0;
  let consecutive = 0;
  while (waitedMs < timeoutMs) {
    const step = Math.min(pollMs, timeoutMs - waitedMs);
    await sleep(step);
    waitedMs += step;
    if (probe()) {
      consecutive += 1;
      // `daemonOk` runs `docker info --format {{json .ServerVersion}}`: two in a
      // row means the engine stayed up, not just that it answered once.
      if (consecutive >= 2) {
        log(`Docker is ready (${Math.round(waitedMs / 1000)}s).`);
        return { ok: true, started: true, waitedMs, detail: "ready" };
      }
    } else {
      consecutive = 0;
    }
  }

  return {
    ok: false,
    started: true,
    waitedMs,
    detail: `Docker did not become ready within ${Math.round(timeoutMs / 1000)}s`,
  };
}
