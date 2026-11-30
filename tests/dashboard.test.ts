import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { request as httpRequest } from "node:http";
import { createServer as createNetServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const BIN = join(ROOT, "bin", "force");

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createNetServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const port = (server.address() as { port: number }).port;
      server.close(() => resolve(port));
    });
  });
}

function health(port: number): Promise<Record<string, unknown> | null> {
  return new Promise((resolve) => {
    const req = httpRequest(
      {
        host: "127.0.0.1",
        port,
        path: "/api/health",
        headers: { Host: `127.0.0.1:${port}` },
        timeout: 500,
        agent: false,
      },
      (res) => {
        let body = "";
        res.setEncoding("utf8");
        res.on("data", (chunk: string) => {
          body += chunk;
        });
        res.on("end", () => {
          try {
            resolve(JSON.parse(body) as Record<string, unknown>);
          } catch {
            resolve(null);
          }
        });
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

async function waitFor<T>(fn: () => Promise<T | null>, timeoutMs = 10_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await fn();
    if (value !== null) return value;
    if (Date.now() >= deadline) throw new Error("timed out");
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

function stopChild(child: ChildProcess): Promise<number | null> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
    }, 5000);
    child.once("exit", (code) => {
      clearTimeout(timer);
      resolve(code);
    });
    child.kill("SIGTERM");
  });
}

// /tmp is often mounted noexec, so the browser stub lives beside the repo
// (removed in each test's teardown) where execution is allowed.
function makeBrowserStub(): { bin: string; marker: string; cleanup: () => void } {
  const dir = realpathSync(mkdtempSync(join(ROOT, ".dashboard-stub-")));
  const bin = join(dir, "fake-browser.sh");
  const marker = join(dir, "browser-opened.txt");
  writeFileSync(bin, '#!/bin/sh\nprintf "%s" "$1" > "${FORCE_BROWSER_MARKER_PATH}"\n');
  chmodSync(bin, 0o755);
  return { bin, marker, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

function envFor(home: string, extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  return { ...process.env, FORCE_HOME: home, FORCE_NO_TELEMETRY: "1", ...extra };
}

test("second force dashboard reports the running instance, opens the browser, exits 0", async (t) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "force-dash-")));
  const home = join(root, "force");
  const { bin: browserBin, marker, cleanup: cleanupStub } = makeBrowserStub();
  const port = await freePort();

  // A stale pidfile must be removed, not trusted.
  mkdirSync(home, { recursive: true, mode: 0o700 });
  writeFileSync(
    join(home, "dashboard.pid"),
    JSON.stringify({ pid: 99_999_999, port: 1234, started_at: "2026-01-01T00:00:00.000Z" }),
  );

  const child = spawn(
    process.execPath,
    ["--no-warnings", BIN, "dashboard", "--port", String(port)],
    {
      cwd: ROOT,
      env: envFor(home, {
        FORCE_BROWSER_BIN: browserBin,
        FORCE_BROWSER_MARKER_PATH: marker,
      }),
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) await stopChild(child);
    cleanupStub();
    rmSync(root, { recursive: true, force: true });
  });

  const body = await waitFor(async () => {
    const healthBody = await health(port);
    return healthBody?.app === "force" ? healthBody : null;
  });
  assert.equal(body.app, "force");

  const pidfile = join(home, "dashboard.pid");
  const stored = JSON.parse(readFileSync(pidfile, "utf8")) as {
    pid: number;
    port: number;
    started_at: string;
  };
  assert.equal(stored.pid, child.pid);
  assert.equal(stored.port, port);
  assert.ok(stored.started_at.endsWith("Z"));

  // The new server opened the browser with the fixed URL (integer port only).
  const opened = await waitFor(async () => {
    if (!existsSync(marker)) return null;
    const text = readFileSync(marker, "utf8");
    return text === `http://127.0.0.1:${port}` ? text : null;
  });
  assert.equal(opened, `http://127.0.0.1:${port}`);

  rmSync(marker);
  const second = spawnSync(
    process.execPath,
    ["--no-warnings", BIN, "dashboard", "--port", String(port)],
    {
      cwd: ROOT,
      encoding: "utf8",
      timeout: 15_000,
      env: envFor(home, {
        FORCE_BROWSER_BIN: browserBin,
        FORCE_BROWSER_MARKER_PATH: marker,
      }),
    },
  );
  assert.equal(second.status, 0);
  assert.equal(second.stderr, "");
  assert.equal(second.stdout, `FORCE dashboard already running: http://127.0.0.1:${port}\n`);
  assert.equal(readFileSync(marker, "utf8"), `http://127.0.0.1:${port}`);

  const code = await stopChild(child);
  assert.equal(code, 0);
  assert.equal(existsSync(pidfile), false, "SIGTERM removes the pidfile");
});

test("a port held by a non-FORCE process exits 1 and opens nothing", async (t) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "force-dash-busy-")));
  const home = join(root, "force");
  const { bin: browserBin, marker, cleanup: cleanupStub } = makeBrowserStub();
  const port = await freePort();

  const other = createNetServer((socket) => socket.end("HTTP/1.1 200 OK\r\nContent-Length: 0\r\n\r\n"));
  await new Promise<void>((resolve) => other.listen(port, "127.0.0.1", () => resolve()));
  t.after(() => {
    other.close();
    cleanupStub();
    rmSync(root, { recursive: true, force: true });
  });

  const result = spawnSync(
    process.execPath,
    ["--no-warnings", BIN, "dashboard", "--port", String(port)],
    {
      cwd: ROOT,
      encoding: "utf8",
      timeout: 15_000,
      env: envFor(home, {
        FORCE_BROWSER_BIN: browserBin,
        FORCE_BROWSER_MARKER_PATH: marker,
      }),
    },
  );
  assert.equal(result.status, 1);
  assert.equal(result.stdout, "");
  assert.equal(result.stderr, `Port ${port} in use by another process.\n`);
  assert.equal(existsSync(marker), false);
  assert.equal(existsSync(join(home, "dashboard.pid")), false);
});

test("an out-of-range port is a usage error", () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "force-dash-usage-")));
  try {
    for (const value of ["80", "70000", "abc"]) {
      const result = spawnSync(
        process.execPath,
        ["--no-warnings", BIN, "dashboard", "--port", value],
        { cwd: ROOT, encoding: "utf8", timeout: 15_000, env: envFor(join(root, "force")) },
      );
      assert.equal(result.status, 2);
      assert.match(result.stderr, /Usage: force dashboard/);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});


test("an installed CLI upgrades only its dashboard after a production export changes", async (t) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "force-dash-upgrade-")));
  const install = join(root, "install");
  mkdirSync(install);
  for (const path of ["src", "bin", "package.json"]) cpSync(join(ROOT, path), join(install, path), { recursive: true });
  const out = join(install, "dashboard", "out");
  mkdirSync(out, { recursive: true });
  writeFileSync(join(out, "index.html"), "<html><head></head><script>window.version=1</script></html>");
  const home = join(root, "home");
  const port = await freePort();
  const children: ChildProcess[] = [];
  const launch = () => {
    const child = spawn(process.execPath, ["--no-warnings", join(install, "bin", "force"), "dashboard", "--port", String(port)], {
      env: envFor(home, { FORCE_NO_OPEN: "1" }), stdio: ["ignore", "pipe", "pipe"],
    });
    children.push(child); return child;
  };
  t.after(async () => {
    for (const child of children) if (child.exitCode === null && child.signalCode === null) await stopChild(child);
    rmSync(root, { recursive: true, force: true });
  });
  // Emulate an installed server from before build identity was introduced.
  const apiFile = join(install, "src", "server", "api.ts");
  const apiSource = readFileSync(apiFile, "utf8");
  writeFileSync(apiFile, apiSource.replace("dashboard: { revision: DASHBOARD_REVISION, buildId: build.id },", ""));
  const first = launch();
  const initial = await waitFor(async () => { const h = await health(port); return h?.pid === first.pid ? h : null; });
  assert.equal(initial.dashboard, undefined);
  writeFileSync(apiFile, apiSource);
  writeFileSync(join(out, "index.html"), "<html><head></head><script>window.version=2</script></html>");
  const second = launch();
  let output = "";
  second.stdout!.on("data", chunk => { output += chunk; });
  const upgraded = await waitFor(async () => { const h = await health(port); return h?.pid === second.pid ? h : null; });
  assert.notDeepEqual(upgraded.dashboard, initial.dashboard);
  await waitFor(async () => first.exitCode === 0 ? true : null);
  assert.match(output, /Restarted the outdated dashboard server/);
  const response = await fetch(`http://127.0.0.1:${port}`);
  const html = await response.text();
  assert.match(html, /window.version=2/);
  const reused = spawnSync(process.execPath, ["--no-warnings", join(install, "bin", "force"), "dashboard", "--port", String(port)], {
    env: envFor(home, { FORCE_NO_OPEN: "1" }), encoding: "utf8", timeout: 10_000,
  });
  assert.equal(reused.status, 0);
  assert.match(reused.stdout, /already running/);
});


test("upgrade refuses to signal a server whose OS command is not force dashboard", async t => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "force-dash-owner-")));
  const port = await freePort();
  const other = spawn(process.execPath, ["--input-type=module", "-e", `
    import {createServer} from 'node:http';
    createServer((req,res)=>res.end(JSON.stringify({app:'force',pid:process.pid,port:${port}}))).listen(${port},'127.0.0.1');
  `], { stdio: "ignore" });
  t.after(async () => {
    if (other.exitCode === null && other.signalCode === null) await stopChild(other);
    rmSync(root, { recursive: true, force: true });
  });
  await waitFor(() => health(port));
  writeFileSync(join(root, "dashboard.pid"), JSON.stringify({ pid: other.pid, port, started_at: new Date().toISOString() }));
  const result = spawnSync(process.execPath, ["--no-warnings", BIN, "dashboard", "--port", String(port)], {
    env: envFor(root, { FORCE_NO_OPEN: "1" }), encoding: "utf8", timeout: 10_000,
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /process ownership could not be verified/);
  assert.equal((await health(port))?.pid, other.pid, "unrelated process remains alive");
});
