import { spawn, type ChildProcess } from "node:child_process";
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, realpathSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { join } from "node:path";

export class GatewayError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "GatewayError";
  }
}

function hermesBin(): string {
  return process.env.FORCE_HERMES || "hermes";
}

function realpathOr(value: string): string {
  try {
    return realpathSync(value);
  } catch {
    return value;
  }
}

interface GatewayStateFile {
  hermes_home?: unknown;
  gateway_state?: unknown;
}

function readState(home: string): GatewayStateFile | null {
  try {
    const parsed = JSON.parse(readFileSync(join(home, "gateway_state.json"), "utf8")) as unknown;
    if (typeof parsed !== "object" || parsed === null) return null;
    return parsed as GatewayStateFile;
  } catch {
    return null;
  }
}

function stateNamesHome(state: GatewayStateFile, home: string): boolean {
  if (typeof state.hermes_home !== "string") return false;
  return realpathOr(state.hermes_home) === realpathOr(home);
}

export interface GatewayHandle {
  child: ChildProcess;
  stop: () => void;
}

const GATEWAY_TIMEOUT_MS = 60_000;
const GATEWAY_POLL_MS = 100;
const STOP_GRACE_MS = 5_000;

/**
 * Start `hermes gateway run -q` for a project home and wait
 * until its socket and state file are ready. Throws GatewayError on timeout.
 */
export async function startGateway(home: string, executable = hermesBin()): Promise<GatewayHandle> {
  const logsDir = join(home, "logs");
  mkdirSync(logsDir, { recursive: true, mode: 0o700 });
  const logFd = openSync(join(logsDir, "force-gateway.log"), "a", 0o600);

  const child = spawn(executable, ["gateway", "run", "-q"], {
    env: { ...process.env, HERMES_HOME: home },
    stdio: ["ignore", logFd, logFd],
    detached: false,
  });
  closeSync(logFd);

  let spawnError: Error | null = null;
  child.on("error", (error: Error) => {
    spawnError = error;
  });

  const sock = join(home, "gateway.sock");
  const deadline = Date.now() + GATEWAY_TIMEOUT_MS;
  let ready = false;
  while (Date.now() < deadline) {
    if (spawnError !== null || child.exitCode !== null || child.signalCode !== null) break;
    const state = readState(home);
    if (
      existsSync(sock) &&
      state !== null &&
      stateNamesHome(state, home) &&
      state.gateway_state === "running"
    ) {
      ready = true;
      break;
    }
    await delay(GATEWAY_POLL_MS);
  }

  if (!ready) {
    try {
      child.kill("SIGKILL");
    } catch {
      /* already gone */
    }
    const reason =
      spawnError !== null
        ? `gateway spawn failed: ${(spawnError as Error).message.slice(0, 200)}`
        : `gateway did not become ready within ${GATEWAY_TIMEOUT_MS} ms`;
    throw new GatewayError(reason);
  }

  const stop = (): void => {
    if (child.exitCode !== null || child.signalCode !== null) return;
    try {
      child.kill("SIGTERM");
    } catch {
      return;
    }
    const timer = setTimeout(() => {
      if (child.exitCode === null && child.signalCode === null) {
        try {
          child.kill("SIGKILL");
        } catch {
          /* already gone */
        }
      }
    }, STOP_GRACE_MS);
    timer.unref();
  };

  return { child, stop };
}

function pidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

export function gatewayHealthy(home: string, pid: number): boolean {
  const state = readState(home);
  if (state === null) return false;
  return (
    stateNamesHome(state, home) &&
    state.gateway_state === "running" &&
    pidAlive(pid)
  );
}
