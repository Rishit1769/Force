import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import type { AddressInfo } from "node:net";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { pidAlive } from "../core/lock.ts";
import { forceHome } from "../core/paths.ts";
import { DASHBOARD_REVISION, loadDashboardBuild } from "../server/dashboardBuild.ts";
import { createServer } from "../server/api.ts";
import { startCollector } from "../core/telemetry.ts";
import { defaultIo, type CliIo } from "./init.ts";

const DEFAULT_PORT = 4777;
const STATIC_DIR = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "dashboard", "out");

interface PidFile {
  pid: number;
  port: number;
  started_at: string;
}

function say(io: CliIo, line: string): void {
  io.stdout.write(`${line}\n`);
}

function warn(io: CliIo, line: string): void {
  io.stderr.write(`${line}\n`);
}

function parsePort(args: string[]): number | null {
  let raw: string | null = null;
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === "--port") {
      raw = args[i + 1] ?? "";
      i += 1;
    } else if (arg.startsWith("--port=")) {
      raw = arg.slice("--port=".length);
    }
  }
  if (raw === null) return DEFAULT_PORT;
  if (!/^\d+$/.test(raw)) return null;
  const port = Number(raw);
  if (!Number.isInteger(port) || port < 1024 || port > 65535) return null;
  return port;
}

function readTrustedHostnames(home: string): string[] {
  const file = join(home, "dashboard-trusted-hosts");
  let contents: string;
  try {
    contents = readFileSync(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }

  const hostnames = contents.split("\n").map((line) => line.trim().toLowerCase()).filter(Boolean);
  const dnsLabel = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
  for (const hostname of hostnames) {
    const labels = hostname.split(".");
    if (hostname.length > 253 || labels.length < 2 ||
        !labels.every((label) => dnsLabel.test(label)) || !/[a-z]/.test(labels.at(-1)!)) {
      throw new Error("dashboard-trusted-hosts requires one fully qualified DNS hostname per line.");
    }
  }
  return hostnames;
}

function readPidFile(file: string): PidFile | null {
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8")) as Partial<PidFile>;
    if (
      typeof parsed.pid !== "number" ||
      typeof parsed.port !== "number" ||
      typeof parsed.started_at !== "string"
    ) {
      return null;
    }
    return { pid: parsed.pid, port: parsed.port, started_at: parsed.started_at };
  } catch {
    return null;
  }
}

function removePidFile(file: string): void {
  try {
    unlinkSync(file);
  } catch {
    // already gone
  }
}

/** GET /api/health with an explicit Host header. Resolves null on any failure. */
interface Health { app?: unknown; pid?: number; dashboard?: { revision?: string; buildId?: string } }

function health(port: number): Promise<Health | null> {
  return new Promise((resolve) => {
    const req = request(
      {
        host: "127.0.0.1",
        port,
        path: "/api/health",
        method: "GET",
        headers: { Host: `127.0.0.1:${port}` },
        timeout: 2000,
        agent: false,
      },
      (res) => {
        let body = "";
        res.setEncoding("utf8");
        res.on("data", (chunk: string) => {
          if (body.length < 4096) body += chunk;
        });
        res.on("end", () => {
          try {
            const parsed = JSON.parse(body) as Health;
            resolve(parsed.app === "force" ? parsed : null);
          } catch {
            resolve(null);
          }
        });
        res.on("error", () => resolve(null));
      },
    );
    req.on("timeout", () => {
      req.destroy();
      resolve(null);
    });
    req.on("error", () => resolve(null));
    req.end();
  });
}

function openBrowser(io: CliIo, port: number): void {
  if (io.env.FORCE_NO_OPEN === "1") return;
  const url = `http://127.0.0.1:${port}`;
  const bin =
    io.env.FORCE_BROWSER_BIN ?? (process.platform === "darwin" ? "open" : "xdg-open");
  try {
    spawnSync(bin, [url], { stdio: "ignore", timeout: 5000 });
  } catch {
    // Browser launch is best effort; the URL is printed regardless.
  }
}

function listen(server: ReturnType<typeof createServer>, port: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const onError = (error: Error): void => {
      server.off("listening", onListening);
      reject(error);
    };
    const onListening = (): void => {
      server.off("error", onError);
      resolve();
    };
    server.once("error", onError);
    server.once("listening", onListening);
    server.listen(port, "127.0.0.1");
  });
}

export async function cmdDashboard(args: string[], io: CliIo = defaultIo()): Promise<number> {
  let port = parsePort(args);
  if (port === null) {
    warn(io, "Usage: force dashboard [--port 1024-65535]");
    return 2;
  }

  const home = forceHome();
  mkdirSync(home, { recursive: true, mode: 0o700 });
  const pidfile = join(home, "dashboard.pid");

  let trustedHostnames: string[];
  try {
    trustedHostnames = readTrustedHostnames(home);
  } catch (error) {
    warn(io, `Dashboard configuration error: ${(error as Error).message}`);
    return 1;
  }

  const expectedBuild = loadDashboardBuild(STATIC_DIR).id;
  const current = (body: Health): boolean => body.dashboard?.revision === DASHBOARD_REVISION &&
    body.dashboard?.buildId === expectedBuild;
  const existing = readPidFile(pidfile);
  if (existing !== null) {
    const alive = pidAlive(existing.pid);
    if (alive) {
      const body = await health(existing.port);
      if (body !== null) {
        if (current(body)) {
          say(io, `FORCE dashboard already running: http://127.0.0.1:${existing.port}`);
          openBrowser(io, existing.port);
          return 0;
        }
        // Only signal the pidfile owner after both HTTP and OS process identity agree.
        // Never follow a registry, orchestrator or worker PID here.
        const command = spawnSync("ps", ["-p", String(existing.pid), "-o", "command="], { encoding: "utf8" });
        if (body.pid !== existing.pid || command.status !== 0 ||
            !/(?:^|\s)\S*\/force\s+dashboard(?:\s|$)/.test(command.stdout.trim()) ||
            readPidFile(pidfile)?.pid !== existing.pid) {
          warn(io, "Dashboard upgrade requires restart, but its process ownership could not be verified.");
          return 1;
        }
        try {
          process.kill(existing.pid, "SIGTERM");
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "ESRCH") {
            warn(io, "Dashboard could not be stopped safely.");
            return 1;
          }
        }
        const deadline = Date.now() + 5000;
        while (await health(existing.port)) {
          if (Date.now() >= deadline) {
            warn(io, "Dashboard did not stop; refusing to terminate it forcibly.");
            return 1;
          }
          await new Promise((resolve) => setTimeout(resolve, 50));
        }
        port = existing.port;
        say(io, "Restarted the outdated dashboard server.");
      } else {
        warn(io, "Dashboard pidfile points to a live process that did not answer health checks; leaving it untouched.");
        return 1;
      }
    }
    // Remove a dead or gracefully stopped dashboard's record only if still owned.
    if (readPidFile(pidfile)?.pid === existing.pid) removePidFile(pidfile);
  }

  // A FORCE server may be listening without a pidfile (e.g. FORCE_HOME changed).
  const listening = await health(port);
  if (listening !== null) {
    if (!current(listening)) {
      warn(io, "Outdated dashboard has no verified pidfile; restart its dashboard process explicitly.");
      return 1;
    }
    say(io, `FORCE dashboard already running: http://127.0.0.1:${port}`);
    openBrowser(io, port);
    return 0;
  }

  const server = createServer({ port, forceHome: home, staticDir: STATIC_DIR, trustedHostnames });
  try {
    await listen(server, port);
  } catch (error) {
    server.close();
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "EADDRINUSE") {
      const winner = await health(port);
      if (winner !== null && current(winner)) {
        say(io, `FORCE dashboard already running: http://127.0.0.1:${port}`);
        openBrowser(io, port);
        return 0;
      }
      warn(io, `Port ${port} in use by another process.`);
      return 1;
    }
    warn(io, `Dashboard failed to start: ${(error as Error).message}`);
    return 1;
  }

  // Local telemetry (system, quota snapshots, lanes). Observability only: the
  // autonomous runtime never reads it, and FORCE_NO_TELEMETRY=1 disables it.
  if (io.env.FORCE_NO_TELEMETRY !== "1") {
    try {
      const which = spawnSync("which", ["hermes"], { encoding: "utf8" });
      const collector = startCollector({
        file: join(home, "telemetry.db"),
        hermesBin: which.status === 0 ? which.stdout.trim() : null,
        hermesHome: io.env.HERMES_HOME || undefined,
      });
      server.on("close", () => collector.stop());
    } catch (error) {
      warn(io, `Telemetry collector disabled: ${(error as Error).message}`);
    }
  }

  const address = server.address();
  if (typeof address !== "object" || address === null) {
    server.close();
    warn(io, "Dashboard failed to bind 127.0.0.1.");
    return 1;
  }
  if ((address as AddressInfo).address !== "127.0.0.1") {
    server.close();
    warn(io, `Refusing to serve on ${(address as AddressInfo).address}.`);
    return 1;
  }

  const pid: PidFile = {
    pid: process.pid,
    port,
    started_at: new Date().toISOString(),
  };
  writeFileSync(pidfile, `${JSON.stringify(pid)}\n`, { mode: 0o600 });
  chmodSync(pidfile, 0o600);

  await health(port);
  openBrowser(io, port);
  say(io, `FORCE dashboard: http://127.0.0.1:${port}`);

  return await new Promise<number>((resolveExit) => {
    let done = false;
    const finish = (code: number): void => {
      if (done) return;
      done = true;
      const current = readPidFile(pidfile);
      if (current !== null && current.pid === process.pid) removePidFile(pidfile);
      server.closeAllConnections();
      server.close(() => resolveExit(code));
      setTimeout(() => resolveExit(code), 500).unref();
    };
    process.once("SIGINT", () => finish(0));
    process.once("SIGTERM", () => finish(0));
  });
}
