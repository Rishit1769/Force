import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import type { AddressInfo } from "node:net";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { pidAlive } from "../core/lock.ts";
import { forceHome } from "../core/paths.ts";
import { createServer } from "../server/api.ts";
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
function health(port: number): Promise<{ app?: unknown } | null> {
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
            const parsed = JSON.parse(body) as { app?: unknown };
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
  const port = parsePort(args);
  if (port === null) {
    warn(io, "Usage: force dashboard [--port 1024-65535]");
    return 2;
  }

  const home = forceHome();
  mkdirSync(home, { recursive: true, mode: 0o700 });
  const pidfile = join(home, "dashboard.pid");

  const existing = readPidFile(pidfile);
  if (existing !== null) {
    const alive = pidAlive(existing.pid);
    if (alive) {
      const body = await health(existing.port);
      if (body !== null) {
        say(io, `FORCE dashboard already running: http://127.0.0.1:${existing.port}`);
        openBrowser(io, existing.port);
        return 0;
      }
    }
    // Dead pid, or the pid no longer serves FORCE: the file is stale.
    removePidFile(pidfile);
  }

  // A FORCE server may be listening without a pidfile (e.g. FORCE_HOME changed).
  if ((await health(port)) !== null) {
    say(io, `FORCE dashboard already running: http://127.0.0.1:${port}`);
    openBrowser(io, port);
    return 0;
  }

  const server = createServer({ port, forceHome: home, staticDir: STATIC_DIR });
  try {
    await listen(server, port);
  } catch (error) {
    server.close();
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "EADDRINUSE") {
      if ((await health(port)) !== null) {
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
