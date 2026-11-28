import { existsSync, lstatSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { srcAvailable, srcMissing, type Src } from "./hermes.ts";

export interface Lane {
  key: string;
  lane: string;
  session: string | null;
  tasks: string | null;
  last: string | null;
  failed: boolean;
  root: string;
  locked: boolean;
}

/** KEY=VALUE text. Never sourced; quotes are stripped, comments skipped. */
export function parseLaneEnv(text: string): Record<string, string> {
  const values: Record<string, string> = {};
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (line === "" || line.startsWith("#")) continue;
    const match = /^([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line);
    if (match === null) continue;
    let value = match[2].trim();
    if (
      value.length >= 2 &&
      ((value.startsWith('"') && value.endsWith('"')) ||
        (value.startsWith("'") && value.endsWith("'")))
    ) {
      value = value.slice(1, -1);
    }
    values[match[1]] = value;
  }
  return values;
}

function canon(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return resolve(path);
  }
}

export function defaultLanesDir(): string {
  return join(homedir(), ".local", "state", "ds", "lanes");
}

/**
 * Lanes from `~/.local/state/ds/lanes/*.env`, filtered to the given registered
 * repo roots (canonicalised so a symlinked repo still matches). `locked` is a
 * sibling `<key>.lock` directory.
 */
export function lanes(
  roots: string[],
  dir: string = defaultLanesDir(),
): Src<Lane[]> {
  if (!existsSync(dir)) {
    return srcMissing(`lanes directory not found: ${dir}`);
  }
  const registered = new Set(roots.map(canon));
  let entries: string[];
  try {
    entries = readdirSync(dir);
  } catch (error) {
    return srcMissing(`lanes directory unreadable: ${(error as Error).message.slice(0, 200)}`);
  }
  const found: Lane[] = [];
  for (const name of entries.sort()) {
    if (!name.endsWith(".env")) continue;
    const key = name.slice(0, -4);
    const file = join(dir, name);
    try {
      if (!lstatSync(file).isFile()) continue;
    } catch {
      continue;
    }
    let text: string;
    try {
      text = readFileSync(file, "utf8");
    } catch {
      continue;
    }
    const values = parseLaneEnv(text);
    const root = values.ROOT ?? "";
    if (root === "" || !registered.has(canon(root))) continue;
    const failedRaw = (values.FAILED ?? "").trim().toLowerCase();
    const locked = (() => {
      try {
        return lstatSync(join(dir, `${key}.lock`)).isDirectory();
      } catch {
        return false;
      }
    })();
    found.push({
      key,
      lane: values.LANE ?? key,
      session: values.SESSION ?? null,
      tasks: values.TASKS ?? null,
      last: values.LAST ?? null,
      failed: failedRaw !== "" && failedRaw !== "0" && failedRaw !== "false",
      root,
      locked,
    });
  }
  let newest: string | null = null;
  for (const lane of found) {
    if (lane.last === null) continue;
    const parsed = Date.parse(lane.last.replace(" ", "T"));
    if (!Number.isFinite(parsed)) continue;
    const iso = new Date(parsed).toISOString();
    if (newest === null || parsed > Date.parse(newest)) newest = iso;
  }
  return srcAvailable(found, newest);
}
