import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { request as httpRequest, type IncomingHttpHeaders } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { createServer, type ApiOptions } from "../src/server/api.ts";
import { projectId } from "../src/core/paths.ts";
import { openRegistry } from "../src/core/registry.ts";

const RUN_ID = "r-20260101000000-abcdef";
const SECRET = "Zx9Qw8Er7Ty6Ui5Op4";
const SESSION = "local-abcdef12";

interface Fixture {
  root: string;
  forceHome: string;
  repo: string;
  staticDir: string;
  id: string;
  cleanup: () => void;
}

function makeStateDb(file: string, cwd: string): void {
  const db = new DatabaseSync(file);
  db.exec(`
    CREATE TABLE sessions (
      id TEXT PRIMARY KEY, model TEXT, billing_provider TEXT, started_at TEXT, ended_at TEXT,
      end_reason TEXT, message_count INTEGER, tool_call_count INTEGER, api_call_count INTEGER,
      input_tokens INTEGER, output_tokens INTEGER, cache_read_tokens INTEGER,
      reasoning_tokens INTEGER, cwd TEXT, git_repo_root TEXT, title TEXT
    );
    CREATE TABLE messages (
      id INTEGER PRIMARY KEY, session_id TEXT, tool_calls TEXT, timestamp TEXT
    );
  `);
  db.prepare("INSERT INTO sessions VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)").run(
    SESSION,
    "deepseek-v4.1-flash",
    "opencode-go",
    "2026-01-01T00:00:00.000Z",
    null,
    null,
    3,
    2,
    1,
    10,
    20,
    30,
    40,
    cwd,
    cwd,
    "worker",
  );
  db.prepare("INSERT INTO messages (session_id, tool_calls, timestamp) VALUES (?,?,?)").run(
    SESSION,
    JSON.stringify([{ name: "terminal" }]),
    "2026-01-01T00:00:30.000Z",
  );
  db.close();
}

function setup(t: { after: (fn: () => void) => void }): Fixture {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "force-api-")));
  const forceHome = join(root, "force");
  const repo = join(root, "repo");
  const staticDir = join(root, "out");
  mkdirSync(forceHome, { recursive: true });
  mkdirSync(repo, { recursive: true });
  mkdirSync(staticDir, { recursive: true });
  execFileSync("git", ["init", "-q", repo], { stdio: "ignore" });

  const id = projectId(repo);
  writeFileSync(
    join(repo, "dream_build.md"),
    [
      "# Demo",
      "",
      "**Status:** APPROVED",
      "",
      "## 12. Phases",
      "| Phase | Goal |",
      "|---|---|",
      "| P1 | core |",
      "",
      "## 14. Acceptance criteria",
      "| ID | Requirement |",
      "|---|---|",
      "| AC-1 | it works |",
      "",
      "## 15. Testing",
      "`pnpm test`",
      "",
    ].join("\n"),
  );
  writeFileSync(join(repo, "PROGRESS.md"), "| Phase | Status |\n|---|---|\n| P1 | DONE AC-1 |\n");
  mkdirSync(join(repo, "docs/review/briefs"), { recursive: true });
  mkdirSync(join(repo, "docs/review/runs"), { recursive: true });
  writeFileSync(join(repo, "docs/review/briefs/p3a-core-files.md"), "# brief\n");
  writeFileSync(
    join(repo, "docs/review/runs/p3a-core-files.out"),
    "EXIT=0\nsession_id: local-abcdef12\n",
  );

  const runDir = join(forceHome, "runs", RUN_ID);
  mkdirSync(runDir, { recursive: true });
  writeFileSync(
    join(runDir, "events.jsonl"),
    [
      JSON.stringify({ type: "start", at: "2026-01-01T00:00:00.000Z" }),
      JSON.stringify({ type: "log", line: `token ${SECRET}` }),
      JSON.stringify({ type: "end", at: "2026-01-01T00:02:00.000Z" }),
      "",
    ].join("\n"),
  );
  writeFileSync(join(runDir, "stderr.log"), `error connecting with ${SECRET}\n`);

  // FORCE uses only the main Hermes home; this fixture stands in for ~/.hermes.
  const projectHome = join(forceHome, "hermes-main");
  mkdirSync(projectHome, { recursive: true });
  writeFileSync(join(projectHome, ".env"), `OPENCODE_GO_API_KEY=${SECRET}\n`, { mode: 0o600 });
  makeStateDb(join(projectHome, "state.db"), repo);

  const reg = openRegistry(join(forceHome, "force.db"));
  reg.upsertProject({ id, name: "demo", path: repo, state: "ready", specHash: null });
  reg.insertRun({
    id: RUN_ID,
    projectId: id,
    orchestrator: "claude",
    promptKind: "start",
    sessionId: SESSION,
    eventsPath: join(runDir, "events.jsonl"),
    model: "deepseek-v4.1-flash",
    effort: "low",
    pid: process.pid,
    startedAt: "2026-01-01T00:00:00.000Z",
  });
  reg.addVerification({ projectId: id, command: "pnpm test", passed: true, exitCode: 0 });
  reg.close();

  writeFileSync(join(staticDir, "index.html"), "<html>INDEX</html>\n");
  writeFileSync(join(staticDir, "projects.html"), "<html>PROJECTS</html>\n");
  writeFileSync(join(root, "package.json"), '{"outside":true}\n');

  t.after(() => rmSync(root, { recursive: true, force: true }));
  return {
    root,
    forceHome,
    repo,
    staticDir,
    id,
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  };
}

async function start(
  fixture: Fixture,
  overrides: Partial<ApiOptions> = {},
): Promise<{ server: ReturnType<typeof createServer>; port: number }> {
  const server = createServer({
    port: 0,
    forceHome: fixture.forceHome,
    staticDir: fixture.staticDir,
    lanesDir: fixture.forceHome + "/no-lanes-dir",
    mainHermesHome: fixture.forceHome + "/hermes-main",
    ...overrides,
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const address = server.address() as AddressInfo;
  return { server, port: address.port };
}

async function stop(server: ReturnType<typeof createServer>): Promise<void> {
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
}

interface Response {
  status: number;
  headers: IncomingHttpHeaders;
  body: string;
}

function get(
  port: number,
  path: string,
  options: { host?: string; method?: string; headers?: Record<string, string> } = {},
): Promise<Response> {
  return new Promise((resolve, reject) => {
    const req = httpRequest(
      {
        host: "127.0.0.1",
        port,
        path,
        method: options.method ?? "GET",
        headers: { Host: options.host ?? `127.0.0.1:${port}`, ...options.headers },
        agent: false,
      },
      (res) => {
        let body = "";
        res.setEncoding("utf8");
        res.on("data", (chunk: string) => {
          body += chunk;
        });
        res.on("end", () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body }));
      },
    );
    req.on("error", reject);
    req.end();
  });
}

test("host, method and id guards", async (t) => {
  const fixture = setup(t);
  const { server, port } = await start(fixture);
  t.after(async () => stop(server));

  const health = await get(port, "/api/health");
  assert.equal(health.status, 200);
  assert.equal(JSON.parse(health.body).app, "force");
  assert.equal(health.headers["cache-control"], "no-store");
  assert.equal(health.headers["x-content-type-options"], "nosniff");
  assert.equal(health.headers["access-control-allow-origin"], undefined);

  const evil = await get(port, "/api/health", { host: "evil.com" });
  assert.equal(evil.status, 403);
  const localhost = await get(port, "/api/health", { host: `localhost:${port}` });
  assert.equal(localhost.status, 200);

  const post = await get(port, "/api/health", { method: "POST" });
  assert.equal(post.status, 405);

  assert.equal((await get(port, "/api/projects/deadbeefdead")).status, 404);
  assert.equal((await get(port, "/api/projects/not-an-id")).status, 404);
  assert.equal((await get(port, `/api/projects/${fixture.id}`)).status, 200);
  assert.equal((await get(port, "/api/runs/r-00000000000000-000000")).status, 404);
  assert.equal((await get(port, "/api/nope")).status, 404);
});

test("project, runs, workers, git and tests endpoints serve real data", async (t) => {
  const fixture = setup(t);
  const { server, port } = await start(fixture);
  t.after(async () => stop(server));

  const projects = JSON.parse((await get(port, "/api/projects")).body);
  assert.equal(projects.available, true);
  assert.equal(projects.data.length, 1);

  const detail = JSON.parse((await get(port, `/api/projects/${fixture.id}`)).body);
  assert.equal(detail.available, true);
  assert.equal(detail.data.project.id, fixture.id);
  assert.equal(detail.data.spec.status, "APPROVED");
  assert.equal(detail.data.progress.available, true);
  assert.equal(detail.data.tasks.available, true);

  const runs = JSON.parse((await get(port, `/api/projects/${fixture.id}/runs`)).body);
  assert.equal(runs.data[0].id, RUN_ID);

  const run = JSON.parse((await get(port, `/api/runs/${RUN_ID}`)).body);
  assert.equal(run.data.run.id, RUN_ID);
  assert.equal(run.data.logs.available, true);

  const workers = JSON.parse((await get(port, `/api/workers?project=${fixture.id}`)).body);
  assert.equal(workers.available, true);
  assert.equal(workers.data.length, 1);
  assert.equal(workers.data[0].provider, "opencode-go");

  const tools = JSON.parse(
    (await get(port, `/api/workers/${fixture.id}/${SESSION}/tools`)).body,
  );
  assert.deepEqual(tools.data.map((call: { name: string }) => call.name), ["terminal"]);

  const lanes = JSON.parse((await get(port, "/api/lanes")).body);
  assert.equal(lanes.available, false, "no lanes dir in the fixture");

  const git = JSON.parse((await get(port, `/api/git/${fixture.id}`)).body);
  assert.equal(git.available, true);

  const tests = JSON.parse((await get(port, `/api/tests/${fixture.id}`)).body);
  assert.equal(tests.data.verifications.length, 1);
  assert.equal(tests.data.acs[0].id, "AC-1");
  assert.equal(tests.data.acs[0].evidence.length, 0);

  const tasks = JSON.parse((await get(port, `/api/tasks?project=${fixture.id}`)).body);
  assert.equal(tasks.data[0].pairs[0].out.name, "p3a-core-files.out");

  const blockers = JSON.parse((await get(port, "/api/blockers")).body);
  assert.equal(blockers.available, true);
  assert.equal(blockers.data.length, 0);

  const activity = JSON.parse((await get(port, `/api/activity?project=${fixture.id}`)).body);
  assert.equal(activity.available, true);
  assert.equal(activity.data.length, 1);
  assert.equal(activity.data[0].id, fixture.id);
  assert.equal(activity.data[0].orchestrator.role, "orchestrator");
  assert.equal(JSON.stringify(activity).includes(SECRET), false);

  // The Docker-era security/gate route is retired.
  assert.equal((await get(port, "/api/security")).status, 404);
});

test("no API response ever contains a redacted secret", async (t) => {
  const fixture = setup(t);
  const { server, port } = await start(fixture);
  t.after(async () => stop(server));

  const paths = [
    "/api/projects",
    `/api/projects/${fixture.id}`,
    `/api/projects/${fixture.id}/runs`,
    `/api/runs/${RUN_ID}`,
    `/api/runs/${RUN_ID}/events?after=0`,
    `/api/workers?project=${fixture.id}`,
    "/api/tasks",
    "/api/tests/" + fixture.id,
  ];
  for (const path of paths) {
    const response = await get(port, path);
    assert.equal(response.body.includes(SECRET), false, `${path} leaked the secret`);
  }
  const events = JSON.parse((await get(port, `/api/runs/${RUN_ID}/events?after=0`)).body);
  assert.equal(events.available, true);
  assert.ok(events.data.lines.some((line: string) => line.includes("[REDACTED]")));
  assert.equal(events.data.lines.length, 3);

  const page = JSON.parse((await get(port, `/api/runs/${RUN_ID}/events?after=2`)).body);
  assert.equal(page.data.lines.length, 1);
  assert.equal(page.data.next, 3);
});

test("static export is served with containment and html fallbacks", async (t) => {
  const fixture = setup(t);
  const { server, port } = await start(fixture);
  t.after(async () => stop(server));

  assert.match((await get(port, "/")).body, /INDEX/);
  assert.match((await get(port, "/projects")).body, /PROJECTS/);
  assert.equal((await get(port, "/../package.json")).status, 404);
  assert.equal((await get(port, "/%2e%2e/package.json")).status, 404);
  assert.equal((await get(port, "/..%2fpackage.json")).status, 404);
  assert.equal((await get(port, "/missing.js")).status, 404);
  assert.equal((await get(port, "/missing")).body.includes("INDEX"), true);
});

test("static fallback page is served when the export is missing", async (t) => {
  const fixture = setup(t);
  const { server, port } = await start(fixture, { staticDir: join(fixture.root, "no-out") });
  t.after(async () => stop(server));
  const page = await get(port, "/");
  assert.equal(page.status, 200);
  assert.match(page.body, /Dashboard UI not built\. Run pnpm -C dashboard build\./);
  assert.equal((await get(port, "/api/health")).status, 200);
});

test("trusted dashboard hostnames retain the request guards", async (t) => {
  const fixture = setup(t);
  const host = "workstation.example-tailnet.ts.net";
  const { server, port } = await start(fixture, { trustedHostnames: [host] });
  t.after(async () => stop(server));

  const origin = `https://${host}`;
  const headers = { Origin: origin };
  assert.equal((await get(port, "/", { host, headers })).status, 200);
  assert.equal((await get(port, "/api/health", { host: `${host.toUpperCase()}:443`, headers })).status, 200);
  assert.equal((await get(port, "/api/health", { host, method: "POST", headers })).status, 405);
  assert.equal((await get(port, "/api/health", {
    headers: { Origin: `http://127.0.0.1:${port}` },
  })).status, 200);

  const forwarded = {
    Forwarded: `for=127.0.0.1;host=${host};proto=https`,
    "X-Forwarded-Host": host,
    "X-Forwarded-Proto": "https",
    "X-Forwarded-Port": "443",
  };
  for (const badHost of ["other.example-tailnet.ts.net", `${host}.example.org`, `${host}:4777`]) {
    assert.equal((await get(port, "/api/health", { host: badHost, headers: forwarded })).status, 403);
  }
  for (const badOrigin of ["https://other.example-tailnet.ts.net", `http://${host}`, "null"]) {
    assert.equal((await get(port, "/api/health", {
      host, headers: { ...forwarded, Origin: badOrigin },
    })).status, 403);
  }
  assert.equal((await get(port, "/api/health", { headers: { ...forwarded, Origin: origin } })).status, 403);
});

function openStream(port: number, path: string, headers: Record<string, string> = { Host: `127.0.0.1:${port}` }): Promise<{ req: ReturnType<typeof httpRequest>; text: () => string }> {
  return new Promise((resolve, reject) => {
    const req = httpRequest(
      {
        host: "127.0.0.1",
        port,
        path,
        method: "GET",
        headers,
        agent: false,
      },
      (res) => {
        assert.equal(res.statusCode, 200);
        assert.match(String(res.headers["content-type"]), /text\/event-stream/);
        let body = "";
        res.setEncoding("utf8");
        res.on("data", (chunk: string) => {
          body += chunk;
        });
        resolve({ req, text: () => body });
      },
    );
    req.on("error", reject);
    req.end();
  });
}

test("SSE emits a tick and a ping", async (t) => {
  const fixture = setup(t);
  const host = "workstation.example-tailnet.ts.net";
  const { server, port } = await start(fixture, {
    trustedHostnames: [host],
    streamIntervalMs: 50,
    heartbeatMs: 100,
  });
  t.after(async () => {
    await stop(server);
  });

  const { req, text } = await openStream(port, `/api/stream?project=${fixture.id}`, { Host: host, Origin: `https://${host}` });
  const deadline = Date.now() + 4000;
  while (Date.now() < deadline && !(text().includes("event: tick") && text().includes(": ping"))) {
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  req.destroy();
  const body = text();
  assert.ok(body.includes("event: tick"), `no tick in ${body}`);
  assert.ok(body.includes(": ping"), `no ping in ${body}`);
  assert.ok(body.includes('"projectStates"'));
  assert.equal(body.includes(SECRET), false);
});

test("the 21st concurrent stream is refused with 503", async (t) => {
  const fixture = setup(t);
  const { server, port } = await start(fixture, {
    maxStreams: 1,
    streamIntervalMs: 1000,
    heartbeatMs: 5000,
  });
  t.after(async () => {
    await stop(server);
  });

  const first = await openStream(port, "/api/stream?project=all");
  const second = await get(port, "/api/stream?project=all");
  assert.equal(second.status, 503);
  first.req.destroy();
});

test("collector failures are reported as available:false, not fabricated", async (t) => {
  const fixture = setup(t);
  rmSync(join(fixture.forceHome, "force.db"));
  const { server, port } = await start(fixture);
  t.after(async () => stop(server));

  const projects = JSON.parse((await get(port, "/api/projects")).body);
  assert.equal(projects.available, false);
  assert.match(projects.reason, /registry/);
  const runs = JSON.parse((await get(port, `/api/projects/${fixture.id}/runs`)).body);
  assert.equal(runs.available, false);
});

test("command centre resolves new projects and enforces project ownership of run history and metrics", async (t) => {
  const fixture = setup(t);
  const otherPath = join(fixture.root, "other");
  mkdirSync(otherPath);
  const otherId = projectId(otherPath);
  const reg = openRegistry(join(fixture.forceHome, "force.db"));
  reg.upsertProject({ id: otherId, name: "Other project", path: otherPath, state: "ready" });
  reg.close();
  const { server, port } = await start(fixture);
  try {
    const path = "/api/projects/" + fixture.id + "/command";
    const command = await get(port, path + "?run=" + RUN_ID);
    assert.equal(command.status, 200);
    const view = JSON.parse(command.body).data;
    assert.equal(view.activity.id, fixture.id);
    assert.equal(view.activity.orchestrator.name, "Claude Code orchestrator");
    assert.equal(view.runs.length, 1);
    assert.equal(view.resources, null);
    assert.doesNotMatch(command.body, new RegExp(SECRET));
    const other = "/api/projects/" + otherId + "/command";
    const beforeRun = await get(port, other);
    assert.equal(JSON.parse(beforeRun.body).data.activity.orchestrator, null);
    assert.equal((await get(port, other + "?run=" + RUN_ID)).status, 404);
    assert.equal((await get(port, "/api/metrics/usage?project=ffffffffffff")).status, 404);
    const usage = JSON.parse((await get(port, "/api/metrics/usage?project=" + otherId)).body).data;
    assert.equal(usage.quota, null);
    assert.deepEqual(usage.sessions, []);
  } finally {
    await stop(server);
  }
});
