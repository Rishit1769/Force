import { execFileSync } from "node:child_process";
import { existsSync, lstatSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { readPlan } from "./plan.ts";
import { forceHome } from "./paths.ts";
import { verifyCommits } from "./verification.ts";
import type { Registry } from "./registry.ts";
import { readFileInside, readTailInside } from "./safefs.ts";
import { readSpec } from "./spec.ts";

export type RecoveryReport = {
  specHashOk: boolean;
  specHash: string | null;
  approvedHash: string | null;
  git: {
    head: string | null;
    branch: string | null;
    dirty: string[];
    commitsSinceLastRun: { sha: string; subject: string; phase: string | null }[];
  };
  phases: { id: string; status: string; matchedCommit: boolean }[];
  mismatches: string[];
  acVerified: string[];
  acPending: string[];
  plan?: { state: string; requirements: number; tasks: number };
  lastVerification?: { log: string; failed: { command: string; summary: string | null }[] };
  activeWorkers: { kind: "out_without_exit" | "lane_lock" | "hermes_session"; detail: string }[];
  /** Same signals, but the project gateway (the only way a FORCE worker can run) is down: leftovers of an interrupted run. */
  orphanedWorkers: { kind: "out_without_exit" | "lane_lock" | "hermes_session"; detail: string }[];
  lastRun: {
    id: string;
    orchestrator: string;
    endState: string | null;
    exitCode: number | null;
    sessionId: string | null;
  } | null;
};

const GIT_TIMEOUT_MS = 5000;
const WINDOW_MS = 6 * 60 * 60 * 1000;
const OUT_READ_CAP = 1_048_576;
const REPORT_MAX = 3000;

function git(repo: string, args: string[]): string | null {
  try {
    return execFileSync("git", ["-C", repo, "-c", "core.fsmonitor=false", ...args], {
      encoding: "utf8",
      timeout: GIT_TIMEOUT_MS,
      stdio: ["ignore", "pipe", "pipe"],
    });
  } catch {
    return null;
  }
}

function canon(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return resolve(path);
  }
}

/** `status --porcelain=v1 -z`: `XY path` chunks, rename origins arrive as a second chunk. */
function parseDirty(raw: string): string[] {
  const chunks = raw.split("\0");
  const paths: string[] = [];
  for (let i = 0; i < chunks.length; i += 1) {
    const chunk = chunks[i];
    if (chunk === "") continue;
    const match = /^([ MADRCU?!]{2}) /.exec(chunk);
    if (match === null) {
      paths.push(chunk);
      continue;
    }
    paths.push(chunk.slice(3));
    if (match[1].includes("R") || match[1].includes("C")) i += 1;
  }
  return paths;
}

function phaseOf(subject: string): string | null {
  const match = /^(P\d+)\b/.exec(subject);
  return match === null ? null : match[1];
}

function tableRows(text: string): string[][] {
  const rows: string[][] = [];
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed.startsWith("|")) continue;
    const cells = trimmed
      .replace(/^\|/, "")
      .replace(/\|$/, "")
      .split("|")
      .map((cell) => cell.trim());
    if (cells.length > 0 && cells.every((cell) => cell === "" || /^:?-+:?$/.test(cell))) continue;
    rows.push(cells);
  }
  return rows;
}

function clip(text: string, max: number): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length <= max ? flat : `${flat.slice(0, Math.max(0, max - 1))}…`;
}

/** Lane `.env` files are KEY=VALUE text; never sourced. */
function laneRoot(envFile: string): string | null {
  let text: string;
  try {
    text = readFileSync(envFile, "utf8");
  } catch {
    return null;
  }
  for (const raw of text.split(/\r?\n/)) {
    const match = /^\s*ROOT\s*=\s*(.*)$/.exec(raw);
    if (match === null) continue;
    let value = match[1].trim();
    if (
      value.length >= 2 &&
      ((value.startsWith('"') && value.endsWith('"')) ||
        (value.startsWith("'") && value.endsWith("'")))
    ) {
      value = value.slice(1, -1);
    }
    return value === "" ? null : value;
  }
  return null;
}

function epochMs(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) {
    return value > 1e11 ? value : value * 1000;
  }
  if (typeof value === "bigint") {
    const n = Number(value);
    return n > 1e11 ? n : n * 1000;
  }
  if (typeof value === "string" && value.trim() !== "") {
    const n = Number(value);
    if (Number.isFinite(n)) return n > 1e11 ? n : n * 1000;
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function openReadOnly(file: string): DatabaseSync | null {
  if (!existsSync(file)) return null;
  try {
    return new DatabaseSync(file, { readOnly: true });
  } catch {
    return null;
  }
}

export function reconcile(args: {
  repo: string;
  projectId: string;
  reg: Registry;
  hermesHome: string;
  lanesDir?: string;
  now?: number;
}): RecoveryReport {
  const { repo, projectId, reg } = args;
  const nowMs = args.now ?? Date.now();
  const repoCanon = canon(repo);
  const lastRun = reg.latestRun(projectId);

  const spec = readSpec(repo);
  const specHash = spec?.hash ?? null;
  const approval = specHash === null ? undefined : reg.getApproval(projectId, specHash);
  const approvedHash = approval?.specHash ?? null;

  const head = git(repo, ["rev-parse", "HEAD"])?.trim() ?? null;
  const branch = git(repo, ["rev-parse", "--abbrev-ref", "HEAD"])?.trim() ?? null;
  const statusRaw = git(repo, ["status", "--porcelain=v1", "-z"]);
  const dirty = statusRaw === null ? [] : parseDirty(statusRaw);

  const logArgs = ["log", "--format=%H%x1f%s%x1e"];
  if (lastRun !== undefined) {
    logArgs.push(`--since=${lastRun.startedAt}`);
  } else {
    logArgs.push("-n", "200");
  }
  const logRaw = git(repo, logArgs);
  const commitsSinceLastRun: { sha: string; subject: string; phase: string | null }[] = [];
  if (logRaw !== null) {
    for (const record of logRaw.split("\x1e")) {
      const line = record.trim();
      if (line === "") continue;
      const [sha = "", subject = ""] = line.split("\x1f");
      if (sha === "") continue;
      commitsSinceLastRun.push({ sha, subject, phase: phaseOf(subject) });
    }
  }

  const storedPlan = spec === null || !spec.statusApproved || approvedHash !== spec.hash
    ? { state: "missing" as const } : readPlan(forceHome(), projectId, spec);
  const plan = storedPlan.state === "valid" ? storedPlan.plan : null;
  const progress = readFileInside(repo, "PROGRESS.md");
  const progressText = progress ?? "";
  const phases: { id: string; status: string; matchedCommit: boolean }[] = [];
  for (const row of plan === null ? tableRows(progressText) : []) {
    const idMatch = /^(P\d+)(?:\s|$)/.exec(row[0] ?? "");
    if (idMatch === null) continue;
    const id = idMatch[1];
    const status = row[1] ?? "";
    const matchedCommit = commitsSinceLastRun.some((commit) => commit.phase === id);
    phases.push({ id, status, matchedCommit });
  }

  const mismatches: string[] = [];
  for (const phase of plan?.phases ?? []) {
    const matchedCommit = head !== null && plan !== null && phase.state === "verified" &&
      verifyCommits(repo, head, { ...plan, phases: [phase] });
    phases.push({ id: phase.id, status: phase.state, matchedCommit });
  }
  const isDone = (status: string): boolean => /\b(?:DONE|verified)\b/i.test(status);
  for (const phase of phases) {
    if (isDone(phase.status) && !phase.matchedCommit) {
      mismatches.push(`${phase.id}: DONE in PROGRESS.md but no matching commit in the current history`);
    }
  }
  const seen = new Set<string>();
  for (const commit of commitsSinceLastRun) {
    if (plan !== null || commit.phase === null || seen.has(commit.phase)) continue;
    seen.add(commit.phase);
    const row = phases.find((phase) => phase.id === commit.phase);
    const short = commit.sha.slice(0, 7);
    if (row === undefined) {
      mismatches.push(`${commit.phase}: commit ${short} "${clip(commit.subject, 60)}" but no PROGRESS.md row`);
    } else if (!isDone(row.status)) {
      mismatches.push(`${commit.phase}: commit ${short} but PROGRESS.md says ${row.status === "" ? "no status" : row.status}`);
    }
  }

  const acIds = plan?.conditions.map((condition) => condition.id) ?? spec?.acIds ?? [];
  const receipt = specHash === null ? null : reg.getCompletion(projectId, specHash);
  const acVerified = storedPlan.state === "valid" && receipt?.planHash === storedPlan.hash && receipt.head === head
    ? acIds : [];
  const acPending = acIds.filter((id) => !acVerified.includes(id));

  const activeWorkers: RecoveryReport["activeWorkers"] = [];

  // (a) run outputs without an EXIT= line that are younger than 6 h.
  const runsDir = join(repo, "docs", "review", "runs");
  let outNames: string[] = [];
  try {
    outNames = readdirSync(runsDir).filter((name) => name.endsWith(".out")).sort();
  } catch {
    outNames = [];
  }
  for (const name of outNames) {
    const rel = `docs/review/runs/${name}`;
    let mtimeMs: number;
    try {
      const stats = lstatSync(join(repo, "docs", "review", "runs", name));
      // lstat: symlinks are never followed.
      if (!stats.isFile()) continue;
      mtimeMs = stats.mtimeMs;
    } catch {
      continue;
    }
    if (nowMs - mtimeMs >= WINDOW_MS) continue;
    let content: string | null;
    try {
      content = readTailInside(repo, rel, OUT_READ_CAP);
    } catch {
      content = null;
    }
    if (content === null) continue;
    if (/^EXIT=/m.test(content)) continue;
    const ageMin = Math.max(0, Math.round((nowMs - mtimeMs) / 60000));
    activeWorkers.push({
      kind: "out_without_exit",
      detail: `${rel} has no EXIT= line (${ageMin}m old)`,
    });
  }

  // (b) lane locks whose lane ROOT is this repo.
  for (const lanesDir of args.lanesDir === undefined
    ? [join(forceHome(), "worker-state", projectId, "ds", "lanes"), join(homedir(), ".local", "state", "ds", "lanes")]
    : [args.lanesDir]) {
    let laneNames: string[] = [];
    try {
      laneNames = readdirSync(lanesDir).sort();
    } catch {
      laneNames = [];
    }
    for (const name of laneNames) {
      if (!name.endsWith(".lock")) continue;
      try {
        if (!lstatSync(join(lanesDir, name)).isDirectory()) continue;
      } catch {
        continue;
      }
      const key = name.slice(0, -".lock".length);
      const root = laneRoot(join(lanesDir, `${key}.env`));
      if (root === null || canon(root) !== repoCanon) continue;
      activeWorkers.push({ kind: "lane_lock", detail: `lane ${key} is locked (ROOT=${root})` });
    }
  }

  // (c) open Hermes sessions pointed at this repo.
  const db = openReadOnly(join(args.hermesHome, "state.db"));
  if (db !== null) {
    try {
      const rows = db
        .prepare("SELECT id, started_at, ended_at, cwd, git_repo_root FROM sessions WHERE ended_at IS NULL")
        .all() as { id: unknown; started_at: unknown; ended_at: unknown; cwd: unknown; git_repo_root: unknown }[];
      for (const row of rows) {
        const started = epochMs(row.started_at);
        if (started === null || nowMs - started >= WINDOW_MS) continue;
        const cwd = typeof row.cwd === "string" ? row.cwd : null;
        const root = typeof row.git_repo_root === "string" ? row.git_repo_root : null;
        const matches =
          (cwd !== null && (cwd === "/workspace" || cwd === repo || canon(cwd) === repoCanon)) ||
          (root !== null && (root === repo || canon(root) === repoCanon));
        if (!matches) continue;
        activeWorkers.push({
          kind: "hermes_session",
          detail: `session ${String(row.id)} open since ${new Date(started).toISOString()} (cwd=${cwd ?? "?"})`,
        });
      }
    } catch {
      // A db without a sessions table simply has no active workers.
    } finally {
      try {
        db.close();
      } catch {
        // read-only handle; ignore
      }
    }
  }

  // FORCE workers can only execute through the project gateway that FORCE starts
  // and stops. With that gateway down, the signals above are orphans, not live work.
  const gatewayUp = projectGatewayRunning(args.hermesHome);
  const orphanedWorkers = gatewayUp ? [] : activeWorkers.splice(0, activeWorkers.length);

  const failedChecks = lastRun === undefined ? [] : reg
    .prepare("SELECT command, summary FROM verifications WHERE run_id = ? AND passed = 0 ORDER BY id LIMIT 20")
    .all(lastRun.id) as { command: string; summary: string | null }[];
  const lastVerification = lastRun === undefined || failedChecks.length === 0 ? undefined : {
    log: join(forceHome(), "runs", lastRun.id, "stdout.log"), failed: failedChecks,
  };

  return {
    specHashOk: spec?.statusApproved === true && approvedHash === specHash,
    specHash,
    approvedHash,
    git: { head, branch, dirty, commitsSinceLastRun },
    phases,
    mismatches,
    acVerified,
    acPending,
    lastVerification,
    plan: {
      state: plan?.state ?? storedPlan.state, requirements: plan?.requirements.length ?? 0,
      tasks: plan?.phases.reduce((sum, phase) => sum + phase.tasks.length, 0) ?? 0,
    },
    activeWorkers,
    orphanedWorkers,
    lastRun:
      lastRun === undefined
        ? null
        : {
            id: lastRun.id,
            orchestrator: lastRun.orchestrator,
            endState: lastRun.endState,
            exitCode: lastRun.exitCode,
            sessionId: lastRun.sessionId,
          },
  };
}

function listPreview(items: string[], max: number): string {
  if (items.length <= max) return items.join(", ");
  return `${items.slice(0, max).join(", ")} (+${items.length - max} more)`;
}

export function renderRecovery(r: RecoveryReport): string {
  const lines: string[] = ["## Recovery report"];
  lines.push(
    r.specHash === null
      ? "- spec: missing (dream_build.md not readable)"
      : `- spec: sha256 ${r.specHash.slice(0, 12)} ${r.specHashOk ? "(matches the approved hash)" : "(NOT approved)"}`,
  );
  const head = r.git.head === null ? "no commits yet" : r.git.head.slice(0, 7);
  lines.push(`- git: ${r.git.branch ?? "?"} @ ${head}; ${r.git.dirty.length} dirty file(s)`);
  if (r.git.dirty.length > 0) lines.push(`  - dirty: ${listPreview(r.git.dirty, 15)}`);
  if (r.git.commitsSinceLastRun.length > 0) {
    const commits = r.git.commitsSinceLastRun.map((commit) => {
      const phase = commit.phase === null ? "" : ` [${commit.phase}]`;
      return `${commit.sha.slice(0, 7)}${phase} ${clip(commit.subject, 70)}`;
    });
    lines.push(`- commits since the last run: ${listPreview(commits, 10)}`);
  }
  if (r.phases.length > 0) {
    const phases = r.phases.map(
      (phase) => `${phase.id}=${phase.status === "" ? "?" : phase.status}${phase.matchedCommit ? " (commit ok)" : " (no commit)"}`,
    );
    lines.push(`- phases: ${listPreview(phases, 12)}`);
  }
  if (r.mismatches.length > 0) {
    lines.push("- mismatches (re-verify before trusting PROGRESS.md):");
    for (const mismatch of r.mismatches.slice(0, 8)) lines.push(`  - ${clip(mismatch, 200)}`);
    if (r.mismatches.length > 8) lines.push(`  - (+${r.mismatches.length - 8} more)`);
  }
  if (r.lastVerification !== undefined) {
    lines.push("- Independent checks failed. Review " + r.lastVerification.log + " and correct the implementation or make the checks run on the isolated runtime while preserving their coverage.");
    for (const check of r.lastVerification.failed) {
      lines.push("  - " + clip(check.command, 220) + " — " + clip(check.summary ?? "failed", 220));
    }
  }
  if (r.plan !== undefined) lines.push(`- implementation plan: ${r.plan.state}, ${r.plan.requirements} requirements, ${r.plan.tasks} tasks`);
  const totalAc = r.acVerified.length + r.acPending.length;
  lines.push(
    `- acceptance criteria: ${r.acVerified.length}/${totalAc} independently verified` +
      (r.acPending.length > 0 ? `; pending ${listPreview(r.acPending, 20)}` : ""),
  );
  if (r.orphanedWorkers.length > 0) {
    lines.push(`- interrupted worker leftovers (gateway was down; not running): ${r.orphanedWorkers.length} — re-check their files before reuse`);
    for (const worker of r.orphanedWorkers.slice(0, 8)) lines.push(`  - ${worker.kind}: ${clip(worker.detail, 160)}`);
  }
  if (r.activeWorkers.length > 0) {
    lines.push(`- active workers: ${r.activeWorkers.length} (must be stopped before launch)`);
    for (const worker of r.activeWorkers.slice(0, 8)) lines.push(`  - ${worker.kind}: ${clip(worker.detail, 160)}`);
  } else {
    lines.push("- active workers: none");
  }
  lines.push(
    r.lastRun === null
      ? "- last run: none"
      : `- last run: ${r.lastRun.id} (${r.lastRun.orchestrator}) state ${r.lastRun.endState ?? "?"} exit ${r.lastRun.exitCode ?? "?"} session ${r.lastRun.sessionId ?? "?"}`,
  );

  const text = lines.join("\n");
  if (text.length <= REPORT_MAX) return text;
  const marker = "\n…(truncated)";
  return text.slice(0, REPORT_MAX - marker.length) + marker;
}

/** True when <home>/gateway_state.json says running and its pid is alive. */
export function projectGatewayRunning(home: string): boolean {
  try {
    const st = JSON.parse(readFileSync(join(home, "gateway_state.json"), "utf8")) as { pid?: number; gateway_state?: string };
    if (st.gateway_state !== "running" || typeof st.pid !== "number") return false;
    try {
      process.kill(st.pid, 0);
      return true;
    } catch (error) {
      return (error as NodeJS.ErrnoException).code === "EPERM";
    }
  } catch {
    return false;
  }
}
