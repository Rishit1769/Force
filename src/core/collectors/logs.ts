import {
  closeSync,
  constants,
  existsSync,
  fstatSync,
  lstatSync,
  openSync,
  readSync,
  realpathSync,
  statSync,
} from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { buildRedactor } from "../redact.ts";
import { srcAvailable, srcMissing, type Src } from "./hermes.ts";

const DEFAULT_TAIL_BYTES = 65_536;
const defaultRedact = buildRedactor([]);

/** Tail of a regular file. Symlinks and non-files are refused. */
export function tail(file: string, maxBytes = DEFAULT_TAIL_BYTES): string | null {
  let stats;
  try {
    stats = lstatSync(file);
  } catch {
    return null;
  }
  if (!stats.isFile()) return null;
  const size = stats.size;
  const start = Math.max(0, size - maxBytes);
  let fd: number | null = null;
  try {
    const canonical = realpathSync(file);
    fd = openSync(canonical, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const opened = fstatSync(fd);
    if (!opened.isFile() || opened.dev !== stats.dev || opened.ino !== stats.ino ||
        realpathSync(file) !== canonical) return null;
    const buffer = Buffer.alloc(size - start);
    let offset = 0;
    while (offset < buffer.length) {
      const read = readSync(fd, buffer, offset, buffer.length - offset, start + offset);
      if (read === 0) break;
      offset += read;
    }
    return buffer.subarray(0, offset).toString("utf8");
  } catch {
    return null;
  } finally {
    if (fd !== null) {
      try {
        closeSync(fd);
      } catch {
        // ignore
      }
    }
  }
}

export function mainHermesHome(): string {
  return join(homedir(), ".hermes");
}

/**
 * Redaction set: the main Hermes `.env` plus every FORCE project home `.env`.
 * Callers pass the same redactor to every log string they return.
 */
export function logRedactor(forceHome: string, projectIds: string[]): (text: string) => string {
  const files = [join(mainHermesHome(), ".env")];
  for (const id of projectIds) {
    files.push(join(forceHome, "hermes", "projects", id, ".env"));
  }
  return buildRedactor(files);
}

export interface RunLogs {
  events: string | null;
  stderr: string | null;
}

function newestIso(files: string[]): string | null {
  let newest: string | null = null;
  for (const file of files) {
    try {
      const mtime = statSync(file).mtime.toISOString();
      if (newest === null || Date.parse(mtime) > Date.parse(newest)) newest = mtime;
    } catch {
      // missing
    }
  }
  return newest;
}

export function runLogs(
  forceHome: string,
  runId: string,
  redact: (text: string) => string = defaultRedact,
): Src<RunLogs> {
  const dir = join(forceHome, "runs", runId);
  const eventsFile = join(dir, "events.jsonl");
  const stderrFile = join(dir, "stderr.log");
  const events = tail(eventsFile);
  const stderr = tail(stderrFile);
  if (events === null && stderr === null) {
    return srcMissing(`no run logs under ${dir}`);
  }
  const files = [eventsFile, stderrFile].filter((file) => existsSync(file));
  return srcAvailable(
    {
      events: events === null ? null : redact(events),
      stderr: stderr === null ? null : redact(stderr),
    },
    newestIso(files),
  );
}

export interface HomeLogs {
  agent: string | null;
  errors: string | null;
}

export function homeLogs(home: string, redact: (text: string) => string = () => ""): Src<HomeLogs> {
  const agentFile = join(home, "logs", "agent.log");
  const errorsFile = join(home, "logs", "errors.log");
  const agent = tail(agentFile);
  const errors = tail(errorsFile);
  if (agent === null && errors === null) {
    return srcMissing(`no logs under ${join(home, "logs")}`);
  }
  return srcAvailable(
    {
      agent: agent === null ? null : redact(agent),
      errors: errors === null ? null : redact(errors),
    },
    newestIso([agentFile, errorsFile]),
  );
}

export function egressLogs(
  forceHome: string,
  projectId: string,
  redact: (text: string) => string = defaultRedact,
): Src<string> {
  const file = join(forceHome, "logs", "egress", `${projectId}.jsonl`);
  const text = tail(file);
  if (text === null) {
    return srcMissing(`no egress log for project ${projectId}`);
  }
  return srcAvailable(redact(text), newestIso([file]));
}

/** Split a tail into non-empty lines (used by the SSE event feed). */
export function tailLines(file: string | null, maxBytes = DEFAULT_TAIL_BYTES): string[] {
  if (file === null) return [];
  const text = tail(file, maxBytes);
  if (text === null) return [];
  return text.split(/\r?\n/).filter((line) => line.trim() !== "");
}
