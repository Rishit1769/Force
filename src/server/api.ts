import { existsSync, lstatSync, readdirSync, readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { createServer as createHttpServer, type Server } from "node:http";
import { homedir } from "node:os";
import { dirname, extname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { gitActivity } from "../core/collectors/git.ts";
import { systemHealth } from "../core/collectors/health.ts";
import {
  sessionToolCalls,
  srcAvailable,
  srcMissing,
  workerSessions,
  type Src,
  type WorkerSession,
} from "../core/collectors/hermes.ts";
import { lanes, defaultLanesDir } from "../core/collectors/lanes.ts";
import { homeLogs, logRedactor, runLogs, tail, tailLines } from "../core/collectors/logs.ts";
import {
  briefs,
  pairTasks,
  progressRows,
  runOuts,
  tasks,
} from "../core/collectors/progress.ts";
import { tokensByDay, usageWindows } from "../core/collectors/usage.ts";
import { lockHolder } from "../core/lock.ts";
import { redactJson } from "../core/redact.ts";
import {
  openRegistryReadOnly,
  type Project,
  type Registry,
  type Run,
} from "../core/registry.ts";
import { resolveInside } from "../core/safefs.ts";
import { readPlan } from "../core/plan.ts";
import { committedHead } from "../core/verification.ts";
import { readSpec, type Spec } from "../core/spec.ts";

const APP = "force";
const PROJECT_ID_RE = /^[0-9a-f]{12}$/;
const RUN_ID_RE = /^r-\d{14}-[0-9a-f]{6}$/;
const SESSION_RE = /^[A-Za-z0-9_-]{1,160}$/;
const MAX_PATH = 512;
const ACTIVE_WINDOW_MS = 6 * 60 * 60 * 1000;

let scriptSrc = "script-src 'self'";

/**
 * Next's static export inlines bootstrap scripts. Allow exactly those (sha256 of each
 * inline <script> body in the exported HTML), never 'unsafe-inline'.
 */
export function inlineScriptHashes(staticDir: string): string[] {
  const hashes = new Set<string>();
  const stack = [staticDir];
  let seen = 0;
  while (stack.length > 0 && seen < 5000) {
    const dir = stack.pop() as string;
    let entries: import("node:fs").Dirent[];
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      seen += 1;
      const full = join(dir, entry.name);
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        stack.push(full);
      } else if (entry.isFile() && entry.name.endsWith(".html")) {
        const html = readFileSync(full, "utf8");
        for (const m of html.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/g)) {
          hashes.add(`'sha256-${createHash("sha256").update(m[1], "utf8").digest("base64")}'`);
        }
      }
    }
  }
  return [...hashes].sort();
}

const SECURITY_HEADERS: Record<string, string> = {
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
  "Content-Security-Policy":
    "default-src 'self'; connect-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self'",
  "Referrer-Policy": "no-referrer",
  "X-Frame-Options": "DENY",
};

const CONTENT_TYPES: Readonly<Record<string, string>> = {
  ".html": "text/html; charset=utf-8",
  ".htm": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".txt": "text/plain; charset=utf-8",
  ".map": "application/json; charset=utf-8",
};

const BUILTIN_PAGE = `<!doctype html>
<html><head><meta charset="utf-8"><title>FORCE dashboard</title></head>
<body style="font:16px system-ui;margin:3rem">
<h1>FORCE dashboard</h1>
<p>Dashboard UI not built. Run pnpm -C dashboard build.</p>
<p>The API is available under <code>/api/</code>.</p>
</body></html>
`;

export interface ApiOptions {
  port: number;
  forceHome: string;
  staticDir?: string;
  /** Test overrides; production uses 2000/15000/20. */
  streamIntervalMs?: number;
  heartbeatMs?: number;
  maxStreams?: number;
  mainHermesHome?: string;
  lanesDir?: string;
}

interface ApiContext {
  options: ApiOptions;
  port: number;
  forceHome: string;
  registry(): Registry | null;
  projects(): Project[];
  redactor(): (text: string) => string;
  close(): void;
}

function appVersion(): string {
  const here = dirname(fileURLToPath(import.meta.url));
  try {
    const pkg = JSON.parse(readFileSync(join(here, "..", "..", "package.json"), "utf8")) as {
      version?: unknown;
    };
    return typeof pkg.version === "string" ? pkg.version : "0.0.0";
  } catch {
    return "0.0.0";
  }
}

function canon(path: string): string {
  try {
    return resolve(path);
  } catch {
    return path;
  }
}

function inside(root: string, candidate: string): boolean {
  const real = canon(root);
  const target = canon(candidate);
  return target === real || target.startsWith(real + sep);
}

function loopback(address: string | undefined): boolean {
  if (address === undefined) return false;
  return (
    address === "127.0.0.1" ||
    address === "::1" ||
    address === "::ffff:127.0.0.1" ||
    address.startsWith("127.")
  );
}

function send(
  req: IncomingMessage,
  res: ServerResponse,
  status: number,
  headers: Record<string, string>,
  body: string | Buffer | null,
): void {
  const length = body === null ? 0 : Buffer.isBuffer(body) ? body.length : Buffer.byteLength(body);
  res.writeHead(status, {
    ...SECURITY_HEADERS,
    ...headers,
    "Content-Length": String(length),
  });
  res.end(req.method === "HEAD" ? undefined : (body ?? undefined));
}

function sendJson(req: IncomingMessage, res: ServerResponse, status: number, payload: unknown): void {
  send(
    req,
    res,
    status,
    { "Content-Type": "application/json; charset=utf-8" },
    JSON.stringify(payload),
  );
}

function failure(reason: string): { available: false; reason: string } {
  return { available: false, reason };
}

function message(error: unknown): string {
  return error instanceof Error ? error.message.slice(0, 300) : String(error).slice(0, 300);
}

function guarded<T>(source: string, fn: () => Src<T>): Src<T> {
  try {
    return fn();
  } catch (error) {
    process.stderr.write(`collector ${source} failed: ${message(error)}\n`);
    return srcMissing<T>(message(error));
  }
}

function projectOf(reg: Registry | null, value: string | null): Project | undefined {
  if (reg === null || value === null || value === "") return undefined;
  const byId = PROJECT_ID_RE.test(value) ? reg.getProject(value) : undefined;
  if (byId !== undefined) return byId;
  return reg.listProjects().find((project) => project.name === value);
}

function repoOwning(projects: Project[], path: string | null): Project | undefined {
  if (path === null || path === "") return undefined;
  return projects.find((project) => inside(project.path, path));
}

interface ScopedWorker extends WorkerSession {
  projectId: string | null;
  projectName: string | null;
  home: string;
  mainHome: boolean;
}

/**
 * The project Hermes home is always derived from the server's FORCE_HOME
 * option, never the ambient env of the process that imported this module.
 */
function projectHome(forceHome: string, id: string): string {
  return join(forceHome, "hermes", "projects", id);
}

function scopedWorkers(ctx: ApiContext, reg: Registry | null): ScopedWorker[] {
  const projects = reg === null ? [] : reg.listProjects();
  const rows: ScopedWorker[] = [];
  for (const project of projects) {
    const home = projectHome(ctx.forceHome, project.id);
    const src = workerSessions(home);
    if (!src.available) continue;
    for (const session of src.data) {
      const inRepo =
        (session.cwd !== null && inside(project.path, session.cwd)) ||
        (session.gitRepoRoot !== null && inside(project.path, session.gitRepoRoot));
      if (session.cwd !== null && !inRepo) continue;
      rows.push({
        ...session,
        projectId: project.id,
        projectName: project.name,
        home,
        mainHome: false,
      });
    }
  }
  const main = ctx.options.mainHermesHome ?? join(homedir(), ".hermes");
  const mainSrc = workerSessions(main);
  if (mainSrc.available) {
    for (const session of mainSrc.data) {
      const owner =
        repoOwning(projects, session.cwd) ?? repoOwning(projects, session.gitRepoRoot);
      if (owner === undefined) continue;
      rows.push({
        ...session,
        projectId: owner.id,
        projectName: owner.name,
        home: main,
        mainHome: true,
      });
    }
  }
  return rows;
}

function activeWorkerCount(workers: ScopedWorker[]): number {
  const cutoff = Date.now() - ACTIVE_WINDOW_MS;
  return workers.filter((worker) => {
    if (worker.endedAt !== null) return false;
    if (worker.startedAt === null) return true;
    const started = Date.parse(worker.startedAt);
    return !Number.isFinite(started) || started >= cutoff;
  }).length;
}

function runsFor(reg: Registry | null, projectId?: string): Run[] {
  if (reg === null) return [];
  try {
    if (projectId !== undefined) return reg.listRuns(projectId, 50);
    const rows = reg
      .prepare(
        `SELECT id, project_id AS projectId, orchestrator, session_id AS sessionId,
                resumed_session AS resumedSession, events_path AS eventsPath, model, effort, pid,
                prompt_kind AS promptKind, prev_run_id AS prevRunId, recovery_id AS recoveryId,
                started_at AS startedAt, ended_at AS endedAt, exit_code AS exitCode, end_state AS endState
         FROM runs ORDER BY started_at DESC, id DESC LIMIT 100`,
      )
      .all() as (Omit<Run, "resumedSession"> & { resumedSession: number })[];
    return rows.map((row) => ({ ...row, resumedSession: row.resumedSession === 1 }));
  } catch {
    return [];
  }
}

function sqlRows<T>(reg: Registry | null, sql: string, params: unknown[] = []): T[] {
  if (reg === null) return [];
  try {
    return reg.prepare(sql).all(...(params as (string | number | null)[])) as T[];
  } catch {
    return [];
  }
}

function scopedLanes(ctx: ApiContext, roots: string[]): ReturnType<typeof lanes> {
  const legacy = lanes(roots, defaultLanesDir());
  const scoped = ctx.projects().map((project) =>
    lanes([project.path], join(ctx.forceHome, "worker-state", project.id, "ds", "lanes")));
  const sources = [legacy, ...scoped].filter((source) => source.available);
  if (sources.length === 0) return legacy;
  const entries = new Map(sources.flatMap((source) => source.data.map((lane) => [lane.key, lane] as const)));
  const newest = sources.flatMap((source) => source.at ?? []).sort().at(-1) ?? null;
  return srcAvailable([...entries.values()], newest);
}

function projectPlan(ctx: ApiContext, reg: Registry, project: Project, spec: Spec | null) {
  if (spec === null || !spec.statusApproved || reg.getApproval(project.id, spec.hash) === undefined) {
    return { status: "unapproved" as const, plan: null, completion: null, reason: null };
  }
  const stored = readPlan(ctx.forceHome, project.id, spec);
  if (stored.state !== "valid") {
    return { status: stored.state, plan: null, completion: null, reason: stored.state === "invalid" ? stored.reason : null };
  }
  const receipt = reg.getCompletion(project.id, spec.hash);
  const completion = project.state === "completed" && receipt?.planHash === stored.hash &&
    committedHead(project.path) === receipt.head ? receipt : null;
  return { status: completion === null ? stored.plan.state : "completed" as const, plan: stored.plan, completion, reason: null };
}


function staticFile(staticDir: string | undefined, pathname: string): string | null {
  if (staticDir === undefined || staticDir === "" || !existsSync(staticDir)) return null;
  let rel = pathname.replace(/^\/+/, "");
  if (rel === "") rel = "index.html";
  const hasExtension = extname(rel) !== "";
  const candidates = hasExtension ? [rel] : [`${rel}.html`, "index.html"];
  for (const candidate of candidates) {
    try {
      const full = resolveInside(staticDir, candidate);
      if (lstatSync(full).isFile()) return full;
    } catch {
      continue;
    }
  }
  return null;
}

function serveStatic(
  req: IncomingMessage,
  res: ServerResponse,
  staticDir: string | undefined,
  pathname: string,
): void {
  const file = staticFile(staticDir, pathname);
  if (file === null) {
    if (staticDir === undefined || staticDir === "" || !existsSync(staticDir)) {
      send(req, res, 200, { "Content-Type": "text/html; charset=utf-8" }, BUILTIN_PAGE);
      return;
    }
    sendJson(req, res, 404, failure("not found"));
    return;
  }
  let body: Buffer;
  try {
    body = readFileSync(file);
  } catch {
    sendJson(req, res, 404, failure("not found"));
    return;
  }
  const type = CONTENT_TYPES[extname(file).toLowerCase()] ?? "application/octet-stream";
  send(req, res, 200, { "Content-Type": type }, body);
}

interface Snapshot {
  at: string;
  projectFilter: string;
  projectStates: { id: string; name: string; state: string; updatedAt: string }[];
  runningRuns: { id: string; projectId: string; startedAt: string }[];
  activeWorkerCount: number;
  latestEvents: { runId: string; lines: string[] }[];
}

function buildSnapshot(ctx: ApiContext, filter: string): Snapshot {
  const reg = ctx.registry();
  const projects = ctx.projects().filter(
    (project) => filter === "all" || project.id === filter,
  );
  const runningRuns = sqlRows<{
    id: string;
    projectId: string;
    startedAt: string;
    eventsPath: string | null;
  }>(
    reg,
    `SELECT id, project_id AS projectId, started_at AS startedAt, events_path AS eventsPath
     FROM runs WHERE ended_at IS NULL ORDER BY started_at DESC`,
  ).filter((run) => filter === "all" || run.projectId === filter);
  const workers = activeWorkerCount(scopedWorkers(ctx, reg));
  const redact = ctx.redactor();
  const latestEvents = runningRuns.slice(0, 10).map((run) => ({
    runId: run.id,
    lines: tailLines(run.eventsPath, 262_144).slice(-20).map((line) => redact(line)),
  }));
  return {
    at: new Date().toISOString(),
    projectFilter: filter,
    projectStates: projects.map((project) => ({
      id: project.id,
      name: project.name,
      state: project.state,
      updatedAt: project.updatedAt,
    })),
    runningRuns: runningRuns.map((run) => ({
      id: run.id,
      projectId: run.projectId,
      startedAt: run.startedAt,
    })),
    activeWorkerCount: workers,
    latestEvents,
  };
}

function createContext(options: ApiOptions): ApiContext {
  const port = options.port;
  let cached: Registry | null = null;
  let cachedFor: string | null = null;
  let redactCache: { at: number; key: string; fn: (text: string) => string } | null = null;

  const registry = (): Registry | null => {
    const file = join(options.forceHome, "force.db");
    if (!existsSync(file)) {
      if (cached !== null && cachedFor !== null) {
        try {
          cached.close();
        } catch {
          // ignore
        }
      }
      cached = null;
      cachedFor = null;
      return null;
    }
    if (cached !== null && cachedFor === file) return cached;
    if (cached !== null) {
      try {
        cached.close();
      } catch {
        // ignore
      }
    }
    try {
      cached = openRegistryReadOnly(file);
      cachedFor = file;
      return cached;
    } catch (error) {
      process.stderr.write(`registry open failed: ${message(error)}\n`);
      cached = null;
      cachedFor = null;
      return null;
    }
  };

  const projects = (): Project[] => {
    const reg = registry();
    if (reg === null) return [];
    try {
      return reg.listProjects();
    } catch (error) {
      process.stderr.write(`registry read failed: ${message(error)}\n`);
      return [];
    }
  };

  const redactor = (): ((text: string) => string) => {
    const ids = projects().map((project) => project.id).join(",");
    const key = `${options.forceHome}:${ids}`;
    const now = Date.now();
    if (redactCache !== null && redactCache.key === key && now - redactCache.at < 30_000) {
      return redactCache.fn;
    }
    const fn = logRedactor(options.forceHome, ids === "" ? [] : ids.split(","));
    redactCache = { at: now, key, fn };
    return fn;
  };

  return {
    options,
    port,
    forceHome: options.forceHome,
    registry,
    projects,
    redactor,
    close: () => {
      if (cached !== null) {
        try {
          cached.close();
        } catch {
          // ignore
        }
      }
      cached = null;
    },
  };
}

export function createServer(options: ApiOptions): Server {
  const ctx = createContext(options);
  scriptSrc = ["script-src 'self'", ...inlineScriptHashes(options.staticDir ?? "")].join(" ");
  SECURITY_HEADERS["Content-Security-Policy"] =
    `default-src 'self'; connect-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; ${scriptSrc}; object-src 'none'; base-uri 'none'; frame-ancestors 'none'`;
  const port = options.port;
  const streamIntervalMs = options.streamIntervalMs ?? 2000;
  const heartbeatMs = options.heartbeatMs ?? 15_000;
  const maxStreams = options.maxStreams ?? 20;
  const streams = new Set<ServerResponse>();

  const boundPort = (): number => {
    const address = server.address();
    return typeof address === "object" && address !== null ? address.port : port;
  };

  const handleStream = (
    req: IncomingMessage,
    res: ServerResponse,
    url: URL,
  ): void => {
    const filter = url.searchParams.get("project") ?? "all";
    if (filter !== "all" && !PROJECT_ID_RE.test(filter)) {
      sendJson(req, res, 404, failure("not found"));
      return;
    }
    if (streams.size >= maxStreams) {
      sendJson(req, res, 503, failure("too many concurrent streams"));
      return;
    }
    if (req.method === "HEAD") {
      send(req, res, 200, { "Content-Type": "text/event-stream; charset=utf-8" }, null);
      return;
    }
    res.writeHead(200, {
      ...SECURITY_HEADERS,
      "Content-Type": "text/event-stream; charset=utf-8",
      Connection: "keep-alive",
    });
    res.write("retry: 2000\n\n");
    streams.add(res);
    let last = "";
    const tick = (): void => {
      if (res.writableEnded || res.writableNeedDrain) return;
      try {
        const snapshot = buildSnapshot(ctx, filter);
        // `at` changes every tick; exclude it so identical states emit no diff.
        const signature = JSON.stringify({ ...snapshot, at: "" });
        if (signature === last) return;
        last = signature;
        const json = JSON.stringify(redactJson(snapshot, ctx.redactor()));
        res.write(`event: tick\ndata: ${json}\n\n`);
      } catch (error) {
        process.stderr.write(`sse tick failed: ${message(error)}\n`);
      }
    };
    tick();
    const ticker = setInterval(tick, streamIntervalMs);
    const pinger = setInterval(() => {
      if (!res.writableEnded && !res.writableNeedDrain) res.write(": ping\n\n");
    }, heartbeatMs);
    let cleaned = false;
    const cleanup = (): void => {
      if (cleaned) return;
      cleaned = true;
      clearInterval(ticker);
      clearInterval(pinger);
      streams.delete(res);
    };
    req.on("close", cleanup);
    req.on("close", () => res.end());
    res.on("close", cleanup);
    res.on("error", cleanup);
  };

  const handleApi = (
    req: IncomingMessage,
    res: ServerResponse,
    url: URL,
    pathname: string,
  ): void => {
    const segments = pathname.split("/").filter((part) => part !== "");
    const reg = ctx.registry();
    const redact = ctx.redactor();
    const reply = (status: number, payload: unknown): void => {
      sendJson(req, res, status, redactJson(payload, redact));
    };

    if (segments[1] === "health" && segments.length === 2) {
      sendJson(req, res, 200, {
        app: APP,
        version: appVersion(),
        pid: process.pid,
        port: boundPort(),
      });
      return;
    }

    if (segments[1] === "stream" && segments.length === 2) {
      handleStream(req, res, url);
      return;
    }

    if (segments[1] === "overview" && segments.length === 2) {
      const projects = ctx.projects();
      const counts: Record<string, number> = {};
      for (const project of projects) {
        counts[project.state] = (counts[project.state] ?? 0) + 1;
      }
      const workers = guarded("workers", () => srcAvailable(scopedWorkers(ctx, reg), new Date().toISOString()));
      const workerRows = workers.available ? workers.data : [];
      const runningRuns = sqlRows<{ id: string; projectId: string; startedAt: string }>(
        reg,
        `SELECT id, project_id AS projectId, started_at AS startedAt FROM runs
         WHERE ended_at IS NULL ORDER BY started_at DESC`,
      );
      const usage = guarded("usage", () => usageWindows());
      const latestErrors = sqlRows<{ source: string; message: string; at: string }>(
        reg,
        `SELECT source, message, at FROM collector_errors ORDER BY id DESC LIMIT 10`,
      );
      const health = guarded("health", () =>
        systemHealth({ forceHome: ctx.forceHome, registry: reg, projects }),
      );
      reply(
        200,
        srcAvailable(
          {
            countsByState: counts,
            runningRuns,
            activeWorkerCount: activeWorkerCount(workerRows),
            usage,
            latestErrors,
            health,
          },
          new Date().toISOString(),
        ),
      );
      return;
    }

    if (segments[1] === "projects") {
      if (segments.length === 2) {
        reply(
          200,
          reg === null
            ? failure("registry not found")
            : srcAvailable(ctx.projects(), new Date().toISOString()),
        );
        return;
      }
      const id = segments[2];
      if (!PROJECT_ID_RE.test(id)) {
        reply(404, failure("not found"));
        return;
      }
      const project = reg?.getProject(id);
      if (project === undefined) {
        reply(404, failure("not found"));
        return;
      }
      if (segments.length === 3) {
        const spec = readSpec(project.path);
        const plan = projectPlan(ctx, reg as Registry, project, spec);
        const progress = guarded("progress", () => progressRows(project.path));
        const taskPairs = guarded("tasks", () => tasks(project.path));
        reply(
          200,
          srcAvailable(
            {
              project,
              implementation: plan,
              spec:
                spec === null
                  ? null
                  : {
                      hash: spec.hash,
                      status: spec.status,
                      statusApproved: spec.statusApproved && (reg as Registry).getApproval(id, spec.hash) !== undefined,
                      phases: spec.phases,
                      acIds: spec.acIds,
                      testCommand: spec.testCommand,
                    },
              lock: lockHolder(reg as Registry, id) ?? null,
              progress,
              tasks: taskPairs,
              runs: runsFor(reg, id),
            },
            new Date().toISOString(),
          ),
        );
        return;
      }
      if (segments[3] === "runs" && segments.length === 4) {
        reply(200, srcAvailable(runsFor(reg, id), new Date().toISOString()));
        return;
      }
      reply(404, failure("not found"));
      return;
    }

    if (segments[1] === "runs") {
      const runId = segments[2];
      if (runId === undefined || !RUN_ID_RE.test(runId)) {
        reply(404, failure("not found"));
        return;
      }
      const run = reg?.getRun(runId);
      if (run === undefined) {
        reply(404, failure("not found"));
        return;
      }
      if (segments.length === 3) {
        const transitions = sqlRows<Record<string, unknown>>(
          reg,
          `SELECT id, project_id AS projectId, from_state AS fromState, to_state AS toState,
                  reason, at FROM transitions WHERE project_id = ? ORDER BY at DESC, id DESC LIMIT 100`,
          [run.projectId],
        );
        const gates = sqlRows<Record<string, unknown>>(
          reg,
          `SELECT id, run_id AS runId, project_id AS projectId, check_name AS checkName, ok, detail, at
           FROM gate_results WHERE run_id = ? ORDER BY at DESC, id DESC LIMIT 100`,
          [runId],
        );
        const logs = guarded("runLogs", () => runLogs(ctx.forceHome, run.id, redact));
        reply(
          200,
          srcAvailable(
            {
              run,
              transitions,
              gateResults: gates,
              logs,
              events: tailLines(run.eventsPath, 1_048_576).slice(-100),
            },
            new Date().toISOString(),
          ),
        );
        return;
      }
      if (segments[3] === "events" && segments.length === 4) {
        const afterRaw = Number(url.searchParams.get("after") ?? "0");
        const after = Number.isInteger(afterRaw) && afterRaw >= 0 ? afterRaw : 0;
        if (run.eventsPath === null || !existsSync(run.eventsPath)) {
          reply(200, failure("events file not found"));
          return;
        }
        const lines = tailLines(run.eventsPath, 1_048_576);
        const page = lines.slice(after, after + 500).map((line) => redact(line));
        reply(
          200,
          srcAvailable(
            {
              runId: run.id,
              after,
              lines: page,
              total: lines.length,
              next: after + page.length,
            },
            new Date().toISOString(),
          ),
        );
        return;
      }
      reply(404, failure("not found"));
      return;
    }

    if (segments[1] === "workers") {
      if (segments.length === 2) {
        const filter = projectOf(reg, url.searchParams.get("project"));
        const workers = guarded("workers", () =>
          srcAvailable(scopedWorkers(ctx, reg), new Date().toISOString()),
        );
        if (!workers.available) {
          reply(200, workers);
          return;
        }
        const data =
          filter === undefined
            ? workers.data
            : workers.data.filter((worker) => worker.projectId === filter.id);
        reply(200, srcAvailable(data, workers.at));
        return;
      }
      if (segments.length === 5 && segments[4] === "tools") {
        const projectId = segments[2];
        const session = segments[3];
        if (!PROJECT_ID_RE.test(projectId) || reg?.getProject(projectId) === undefined) {
          reply(404, failure("not found"));
          return;
        }
        if (!SESSION_RE.test(session)) {
          reply(404, failure("not found"));
          return;
        }
        const projectHomePath = projectHome(ctx.forceHome, projectId);
        let calls = guarded("toolCalls", () =>
          sessionToolCalls(projectHomePath, session),
        );
        if (calls.available && calls.data.length === 0) {
          const main = ctx.options.mainHermesHome ?? join(homedir(), ".hermes");
          const fallback = guarded("toolCalls", () => sessionToolCalls(main, session));
          if (fallback.available && fallback.data.length > 0) calls = fallback;
        }
        reply(200, calls);
        return;
      }
      reply(404, failure("not found"));
      return;
    }

    if (segments[1] === "lanes" && segments.length === 2) {
      const roots = ctx.projects().map((project) => project.path);
      reply(
        200,
        guarded("lanes", () =>
          ctx.options.lanesDir === undefined ? scopedLanes(ctx, roots) : lanes(roots, ctx.options.lanesDir),
        ),
      );
      return;
    }

    if (segments[1] === "tasks" && segments.length === 2) {
      const requested = projectOf(reg, url.searchParams.get("project"));
      const projects =
        requested === undefined ? ctx.projects() : [requested];
      const rows = projects.map((project) => {
        const outs = runOuts(project.path);
        const briefFiles = briefs(project.path);
        return {
          projectId: project.id,
          projectName: project.name,
          briefs: briefFiles,
          outs,
          pairs:
            outs.available && briefFiles.available
              ? pairTasks(briefFiles.data, outs.data)
              : null,
        };
      });
      let newest: string | null = null;
      for (const row of rows) {
        const stamps = [
          ...(row.outs.available ? row.outs.data.map((out) => out.mtime) : []),
          ...(row.briefs.available ? row.briefs.data.map((brief) => brief.mtime) : []),
        ];
        for (const stamp of stamps) {
          if (newest === null || Date.parse(stamp) > Date.parse(newest)) newest = stamp;
        }
      }
      reply(200, srcAvailable(rows, newest));
      return;
    }

    if (segments[1] === "git" && segments.length === 3) {
      const id = segments[2];
      if (!PROJECT_ID_RE.test(id)) {
        reply(404, failure("not found"));
        return;
      }
      const project = reg?.getProject(id);
      if (project === undefined) {
        reply(404, failure("not found"));
        return;
      }
      reply(
        200,
        guarded("git", () => gitActivity(project.path)),
      );
      return;
    }

    if (segments[1] === "tests" && segments.length === 3) {
      const id = segments[2];
      if (!PROJECT_ID_RE.test(id)) {
        reply(404, failure("not found"));
        return;
      }
      const project = reg?.getProject(id);
      if (project === undefined) {
        reply(404, failure("not found"));
        return;
      }
      const spec = readSpec(project.path);
      const verifications = sqlRows<{
        id: number;
        projectId: string;
        runId: string | null;
        command: string;
        exitCode: number | null;
        passed: number;
        summary: string | null;
        at: string;
      }>(
        reg,
        `SELECT id, project_id AS projectId, run_id AS runId, command, exit_code AS exitCode,
                passed, summary, at FROM verifications WHERE project_id = ?
         ORDER BY at DESC, id DESC LIMIT 50`,
        [id],
      ).map((row) => ({ ...row, passed: row.passed === 1 }));
      const implementation = projectPlan(ctx, reg as Registry, project, spec);
      const acs = implementation.plan === null
        ? (spec?.acceptance ?? []).map((item) => ({
          id: item.id, requirement: item.text, line: item.line, checkIds: [], evidence: [],
        }))
        : implementation.plan.conditions.map((condition) => ({
          id: condition.id, requirement: condition.description, line: condition.source.startLine,
          checkIds: condition.checkIds,
          evidence: implementation.completion === null ? [] : condition.checkIds.map((checkId) => `${checkId} passed on ${implementation.completion!.head.slice(0, 12)}`),
        }));
      reply(
        200,
        srcAvailable(
          {
            testCommand: spec?.testCommand ?? null,
            verifications,
            acs,
            completion: implementation.completion,
            progress: guarded("progress", () => progressRows(project.path)),
          },
          new Date().toISOString(),
        ),
      );
      return;
    }

    if (segments[1] === "usage" && segments.length === 2) {
      const homes = ctx.projects().map((project) => projectHome(ctx.forceHome, project.id));
      reply(
        200,
        srcAvailable(
          {
            quota: guarded("usage", () => usageWindows()),
            tokens: guarded("tokens", () => tokensByDay(homes)),
          },
          new Date().toISOString(),
        ),
      );
      return;
    }

    if (segments[1] === "blockers" && segments.length === 2) {
      const blockers = ctx
        .projects()
        .filter((project) => project.state === "awaiting_approval" || project.state === "blocked")
        .map((project) => {
          const spec = readSpec(project.path);
          return {
            id: project.id,
            name: project.name,
            path: project.path,
            state: project.state,
            blockReason: project.blockReason,
            specStatus: spec?.status ?? null,
            specHash: project.specHash,
          };
        });
      reply(200, srcAvailable(blockers, new Date().toISOString()));
      return;
    }

    if (segments[1] === "security" && segments.length === 2) {
      const filter = projectOf(reg, url.searchParams.get("project"));
      const events =
        reg === null
          ? []
          : reg.listSecurityEvents({ projectId: filter?.id ?? null, limit: 100 });
      const gates = sqlRows<Record<string, unknown>>(
        reg,
        filter === undefined
          ? `SELECT id, run_id AS runId, project_id AS projectId, check_name AS checkName, ok, detail, at
             FROM gate_results ORDER BY at DESC, id DESC LIMIT 100`
          : `SELECT id, run_id AS runId, project_id AS projectId, check_name AS checkName, ok, detail, at
             FROM gate_results WHERE project_id = ? ORDER BY at DESC, id DESC LIMIT 100`,
        filter === undefined ? [] : [filter.id],
      );
      reply(
        200,
        srcAvailable({ events, gateResults: gates }, new Date().toISOString()),
      );
      return;
    }

    if (segments[1] === "system" && segments.length === 2) {
      reply(
        200,
        guarded("health", () =>
          systemHealth({ forceHome: ctx.forceHome, registry: reg, projects: ctx.projects() }),
        ),
      );
      return;
    }

    reply(404, failure("not found"));
  };

  const server = createHttpServer((req, res) => {
    const remote = req.socket.remoteAddress;
    if (!loopback(remote)) {
      sendJson(req, res, 403, failure("forbidden"));
      return;
    }
    const host = req.headers.host ?? "";
    const expected = boundPort();
    if (host !== `127.0.0.1:${expected}` && host !== `localhost:${expected}`) {
      sendJson(req, res, 403, failure("forbidden"));
      return;
    }
    if (req.method !== "GET" && req.method !== "HEAD") {
      sendJson(req, res, 405, failure("method not allowed"));
      return;
    }
    const rawUrl = req.url ?? "/";
    if (rawUrl.length > MAX_PATH) {
      sendJson(req, res, 404, failure("not found"));
      return;
    }
    let url: URL;
    let pathname: string;
    try {
      url = new URL(rawUrl, `http://127.0.0.1:${port}`);
      pathname = decodeURIComponent(url.pathname);
    } catch {
      sendJson(req, res, 404, failure("not found"));
      return;
    }
    if (pathname.includes("\0") || pathname.split("/").includes("..")) {
      sendJson(req, res, 404, failure("not found"));
      return;
    }
    if (pathname === "/api" || pathname.startsWith("/api/")) {
      handleApi(req, res, url, pathname);
      return;
    }
    serveStatic(req, res, options.staticDir, pathname);
  });

  server.on("close", () => {
    for (const stream of streams) {
      try {
        stream.end();
      } catch {
        // ignore
      }
    }
    streams.clear();
    ctx.close();
  });

  return server;
}
