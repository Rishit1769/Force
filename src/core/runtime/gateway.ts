import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { closeSync, lstatSync, mkdirSync, openSync, readFileSync, realpathSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { join } from "node:path";
import { pidAlive } from "../lock.ts";
import { readFileInside } from "../safefs.ts";

export class GatewayError extends Error {}

export interface GatewayState {
  pid: number;
  start_time: number;
  hermes_home: string;
  gateway_state: string;
  active_agents?: number;
  active_work?: unknown;
}

export function gatewayState(home: string): GatewayState | null {
  try {
    const text = readFileInside(home, "gateway_state.json");
    if (text === null) return null;
    const state = JSON.parse(text);
    if (!Number.isSafeInteger(state.pid) || state.pid <= 1 ||
        typeof state.start_time !== "number" || !Number.isFinite(state.start_time) || state.start_time <= 0 ||
        typeof state.hermes_home !== "string" ||
        realpathSync(state.hermes_home) !== realpathSync(home)) return null;
    return state;
  } catch {
    return null;
  }
}

/** Check process birth as well as PID before borrowing retained metadata. */
function sameProcess(state: GatewayState): boolean {
  if (!pidAlive(state.pid)) return false;
  try {
    if (process.platform === "linux") {
      const stat = readFileSync("/proc/" + state.pid + "/stat", "utf8");
      return Number(stat.slice(stat.lastIndexOf(")") + 2).split(" ")[19]) === state.start_time;
    }
    const start = execFileSync("ps", ["-p", String(state.pid), "-o", "lstart="], {
      encoding: "utf8", timeout: 2000, env: { ...process.env, LC_ALL: "C" },
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    const actual = Date.parse(start);
    return Number.isFinite(actual) && Math.abs(actual - state.start_time * 10) < 2000;
  } catch {
    return false;
  }
}

export function gatewayHealthy(home: string, pid: number, startTime?: number): boolean {
  const state = gatewayState(home);
  try {
    return state !== null && state.pid === pid && state.gateway_state === "running" &&
      (startTime === undefined || startTime === state.start_time) &&
      sameProcess(state) && lstatSync(join(home, "gateway.sock")).isSocket();
  } catch {
    return false;
  }
}

export interface GatewayHandle {
  child: Pick<ChildProcess, "pid">;
  startTime?: number;
  reused?: boolean;
  stop: () => void | Promise<void>;
}

// Hermes can deliberately back off for up to 300 seconds after repeated
// starts. Keep its restart protection and allow that delay plus normal boot.
const START_TIMEOUT_MS = 360_000;
const STOP_GRACE_MS = 5_000;

/** Caller must hold the project's FORCE registry lock through stop(). */
export async function startGateway(
  home: string, executable = process.env.FORCE_HERMES || "hermes", signal?: AbortSignal,
): Promise<GatewayHandle> {
  signal?.throwIfAborted();
  const existing = gatewayState(home);
  if (existing !== null && sameProcess(existing)) {
    const work = existing.active_work;
    const busy = (existing.active_agents ?? 0) !== 0 ||
      (work !== undefined && work !== null && (!Array.isArray(work) || work.length > 0));
    if (!gatewayHealthy(home, existing.pid) || busy) {
      throw new GatewayError("Existing dedicated gateway is busy or not healthy. No process was stopped.");
    }
    // A gateway predating this launch is borrowed. Its full runtime and tool
    // isolation are checked by the caller's gate and live probe.
    return { child: { pid: existing.pid }, startTime: existing.start_time, reused: true, stop: () => {} };
  }

  if (existing === null) {
    const raw = readFileInside(home, "gateway_state.json");
    if (raw !== null) {
      let metadata;
      try { metadata = JSON.parse(raw); } catch { metadata = null; }
      if (metadata?.pid && pidAlive(Number(metadata.pid))) {
        throw new GatewayError("Live gateway metadata cannot be bound to this project. No process was stopped.");
      }
    }
  }

  const logs = join(home, "logs");
  mkdirSync(logs, { recursive: true, mode: 0o700 });
  const fd = openSync(join(logs, "force-gateway.log"), "a", 0o600);
  const child = spawn(executable, ["gateway", "run", "-q"], {
    env: { ...process.env, HERMES_HOME: home },
    stdio: ["ignore", fd, fd],
  });
  closeSync(fd);
  let spawnError: Error | null = null;
  child.on("error", (error) => { spawnError = error; });
  const closed = new Promise<void>((resolve) => child.once("close", () => resolve()));
  let stopping: Promise<void> | undefined;
  const stop = (): Promise<void> => stopping ??= (async () => {
    if (child.exitCode !== null || child.signalCode !== null) return;
    child.kill("SIGTERM");
    const timeout = new AbortController();
    const finished = await Promise.race([
      closed.then(() => true),
      delay(STOP_GRACE_MS, undefined, { signal: timeout.signal }).then(() => false, () => false),
    ]);
    timeout.abort();
    if (!finished && child.exitCode === null && child.signalCode === null) {
      child.kill("SIGKILL");
      await closed;
    }
  })();

  const deadline = Date.now() + START_TIMEOUT_MS;
  let readySince = 0;
  let readyIdentity = "";
  while (!signal?.aborted && Date.now() < deadline && spawnError === null &&
      child.exitCode === null && child.signalCode === null) {
    const state = gatewayState(home);
    // Old state and sockets can survive a crash. Only this child can publish
    // readiness for a newly owned gateway.
    if (state !== null && child.pid === state.pid && gatewayHealthy(home, state.pid, state.start_time)) {
      const identity = state.pid + ":" + state.start_time;
      if (identity !== readyIdentity) {
        readyIdentity = identity;
        readySince = Date.now();
      }
      if (Date.now() - readySince >= 500) {
        return { child, startTime: state.start_time, reused: false, stop };
      }
    } else {
      readySince = 0;
      readyIdentity = "";
    }
    await delay(100);
  }
  await stop();
  throw new GatewayError(spawnError === null
    ? "Dedicated gateway did not publish its own running identity before startup ended."
    : "Gateway spawn failed: " + (spawnError as Error).message);
}
