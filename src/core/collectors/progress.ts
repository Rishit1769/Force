import { lstatSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { resolveInside, readFileInside } from "../safefs.ts";
import { srcAvailable, srcMissing, type Src } from "./hermes.ts";

export interface ProgressRow {
  cells: string[];
}

export interface RunOut {
  name: string;
  exit: number | null;
  mtime: string;
  size: number;
  sessionId: string | null;
}

export interface BriefFile {
  name: string;
  size: number;
  mtime: string;
}

export interface TaskPair {
  brief: BriefFile;
  out: RunOut | null;
}

const OUT_TAIL_BYTES = 65_536;
const OUT_READ_CAP = 1_048_576;

/** Worker outputs in docs/review/runs/ may be named .out, .log or .txt. */
const RUN_OUT_EXTS = [".out", ".log", ".txt"] as const;

function isRunOutName(name: string): boolean {
  const lower = name.toLowerCase();
  if (lower === "run-ds.sh") return false;
  return RUN_OUT_EXTS.some((ext) => lower.endsWith(ext));
}

function stripRunOutExt(name: string): string {
  const lower = name.toLowerCase();
  for (const ext of RUN_OUT_EXTS) {
    if (lower.endsWith(ext)) return name.slice(0, -ext.length);
  }
  return name;
}

interface Row {
  line: string;
}

function tableRows(lines: string[]): Row[] {
  const rows: Row[] = [];
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed.startsWith("|")) continue;
    const cells = trimmed
      .replace(/^\|/, "")
      .replace(/\|$/, "")
      .split("|")
      .map((cell) => cell.trim());
    if (cells.length > 0 && cells.every((cell) => /^:?-+:?$/.test(cell))) continue;
    rows.push({ line: trimmed });
  }
  return rows;
}

/** PROGRESS.md table rows, cells trimmed; separator lines skipped. */
export function progressRows(repo: string): Src<ProgressRow[]> {
  const text = readFileInside(repo, "PROGRESS.md");
  if (text === null) {
    return srcMissing("PROGRESS.md not found");
  }
  const rows = tableRows(text.split(/\r?\n/)).map((row) => ({
    cells: row.line
      .replace(/^\|/, "")
      .replace(/\|$/, "")
      .split("|")
      .map((cell) => cell.trim()),
  }));
  let newest: string | null = null;
  try {
    newest = lstatSync(join(repo, "PROGRESS.md")).mtime.toISOString();
  } catch {
    newest = null;
  }
  return srcAvailable(rows, newest);
}

/** Raw PROGRESS.md text, used for AC evidence on the tests page. */
export function progressText(repo: string): string | null {
  return readFileInside(repo, "PROGRESS.md");
}

function listDir(repo: string, relDir: string): { name: string; full: string; size: number; mtime: string; mtimeMs: number }[] {
  let dir: string;
  try {
    dir = resolveInside(repo, relDir);
  } catch {
    return [];
  }
  let entries: string[];
  try {
    entries = readdirSync(dir);
  } catch {
    return [];
  }
  const files: { name: string; full: string; size: number; mtime: string; mtimeMs: number }[] = [];
  for (const name of entries.sort()) {
    const full = join(dir, name);
    try {
      const stats = lstatSync(full);
      // lstat: symlinks are never followed or reported.
      if (!stats.isFile()) continue;
      files.push({
        name,
        full,
        size: stats.size,
        mtime: stats.mtime.toISOString(),
        mtimeMs: stats.mtimeMs,
      });
    } catch {
      continue;
    }
  }
  return files;
}

function lastMatch(text: string, pattern: RegExp): RegExpExecArray | null {
  const global = new RegExp(pattern.source, pattern.flags.includes("g") ? pattern.flags : `${pattern.flags}g`);
  let last: RegExpExecArray | null = null;
  let match = global.exec(text);
  while (match !== null) {
    last = match;
    match = global.exec(text);
  }
  return last;
}

/**
 * Worker outputs from docs/review/runs/: every regular file ending in .out,
 * .log or .txt (never symlinks, never run-ds.sh). Exit code, mtime, size and
 * the last `session_id: local-…` marker. Only the last 64 KB is inspected.
 */
export function runOuts(repo: string): Src<RunOut[]> {
  const files = listDir(repo, "docs/review/runs").filter((file) => isRunOutName(file.name));
  const outs: RunOut[] = [];
  let newest: string | null = null;
  for (const file of files) {
    let text = "";
    try {
      const read = readFileInside(repo, `docs/review/runs/${file.name}`, OUT_READ_CAP);
      text = read === null ? "" : read.slice(-OUT_TAIL_BYTES);
    } catch {
      text = "";
    }
    const exitMatch = lastMatch(text, /^EXIT=(-?\d+)\s*$/m);
    const sessionMatch = lastMatch(text, /session_id:\s*(local-[0-9a-f]+)/);
    outs.push({
      name: file.name,
      exit: exitMatch === null ? null : Number(exitMatch[1]),
      mtime: file.mtime,
      size: file.size,
      sessionId: sessionMatch === null ? null : sessionMatch[1],
    });
    if (newest === null || file.mtimeMs > Date.parse(newest)) newest = file.mtime;
  }
  if (!listDirExists(repo, "docs/review/runs")) {
    return srcMissing("docs/review/runs not found");
  }
  return srcAvailable(outs, newest);
}

function listDirExists(repo: string, relDir: string): boolean {
  try {
    return lstatSync(resolveInside(repo, relDir)).isDirectory();
  } catch {
    return false;
  }
}

export function briefs(repo: string): Src<BriefFile[]> {
  const files = listDir(repo, "docs/review/briefs").filter((file) => file.name.endsWith(".md"));
  const newest = files.reduce<string | null>((acc, file) => {
    if (acc === null || file.mtimeMs > Date.parse(acc)) return file.mtime;
    return acc;
  }, null);
  if (!listDirExists(repo, "docs/review/briefs")) {
    return srcMissing("docs/review/briefs not found");
  }
  return srcAvailable(
    files.map((file) => ({ name: file.name, size: file.size, mtime: file.mtime })),
    newest,
  );
}

function baseName(name: string, ext: string): string {
  return name.endsWith(ext) ? name.slice(0, -ext.length) : name;
}

/**
 * Pairing rule (deliberately strict but extension-agnostic): a brief
 * `p3a-core-files.md` pairs with any worker output (.out/.log/.txt) whose
 * basename equals `p3a-core-files`, or whose basename is a dash-delimited
 * prefix of the brief basename (`p3a.log` ↔ `p3a-core-files.md`). Comparison
 * is case-insensitive. `p3a-other.log` never pairs with `p3a-core-files.md`;
 * the longest prefix wins.
 */
export function pairTasks(briefList: BriefFile[], outList: RunOut[]): TaskPair[] {
  const result: TaskPair[] = [];
  for (const brief of briefList) {
    const base = baseName(brief.name, ".md").toLowerCase();
    let best: RunOut | null = null;
    let bestLength = -1;
    for (const out of outList) {
      const outBase = stripRunOutExt(out.name).toLowerCase();
      const exact = outBase === base;
      const prefix = base.startsWith(`${outBase}-`);
      if (!exact && !prefix) continue;
      if (outBase.length > bestLength) {
        best = out;
        bestLength = outBase.length;
      }
    }
    result.push({ brief, out: best });
  }
  return result;
}

export function tasks(repo: string): Src<TaskPair[]> {
  const outSrc = runOuts(repo);
  const briefSrc = briefs(repo);
  if (outSrc.available === false && briefSrc.available === false) {
    return srcMissing([outSrc.reason, briefSrc.reason].join("; "));
  }
  const outList = outSrc.available ? outSrc.data : [];
  const briefList = briefSrc.available ? briefSrc.data : [];
  let newest: string | null = null;
  for (const stamp of [
    ...outList.map((out) => out.mtime),
    ...briefList.map((brief) => brief.mtime),
  ]) {
    if (newest === null || Date.parse(stamp) > Date.parse(newest)) newest = stamp;
  }
  return srcAvailable(pairTasks(briefList, outList), newest);
}
