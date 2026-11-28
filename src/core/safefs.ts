import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { randomBytes } from "node:crypto";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

export class PathEscapeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PathEscapeError";
  }
}

function isInside(root: string, candidate: string): boolean {
  return candidate === root || candidate.startsWith(root + sep);
}

export function realRoot(root: string): string {
  const real = realpathSync(root);
  if (!statSync(real).isDirectory()) {
    throw new PathEscapeError(`not a directory: ${root}`);
  }
  return real;
}

export function resolveInside(root: string, rel: string): string {
  const real = realRoot(root);
  if (rel.includes("\0")) throw new PathEscapeError("path contains NUL");
  if (isAbsolute(rel)) throw new PathEscapeError(`absolute path rejected: ${rel}`);

  const target = resolve(real, rel);
  if (!isInside(real, target)) {
    throw new PathEscapeError(`path escapes root: ${rel}`);
  }

  const relParts = relative(real, target);
  if (relParts !== "") {
    let current = real;
    for (const part of relParts.split(sep)) {
      current = join(current, part);
      let stats;
      try {
        stats = lstatSync(current);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return target;
        throw error;
      }
      if (stats.isSymbolicLink()) {
        throw new PathEscapeError(`symlink in path rejected: ${rel}`);
      }
    }
  }
  return target;
}

export function readFileInside(root: string, rel: string, maxBytes = 1_048_576): string | null {
  return readFileBytesInside(root, rel, maxBytes)?.toString("utf8") ?? null;
}

export function readTailInside(root: string, rel: string, maxBytes: number): string | null {
  return readFileBytesInside(root, rel, maxBytes, true)?.toString("utf8") ?? null;
}

export function readFileBytesInside(root: string, rel: string, maxBytes?: number, fromEnd = false): Buffer | null {
  const target = resolveInside(root, rel);
  let stats;
  try {
    stats = lstatSync(target);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
  if (stats.isSymbolicLink()) throw new PathEscapeError(`symlink rejected: ${rel}`);
  if (!stats.isFile()) return null;

  const fd = openSync(target, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const opened = fstatSync(fd);
    if (!opened.isFile() || opened.dev !== stats.dev || opened.ino !== stats.ino ||
        realpathSync(target) !== target) throw new PathEscapeError(`file changed during open: ${rel}`);
    if (maxBytes === undefined) {
      const bytes = readFileSync(fd);
      const after = fstatSync(fd);
      if (opened.size !== after.size || opened.mtimeMs !== after.mtimeMs || opened.ctimeMs !== after.ctimeMs) {
        throw new PathEscapeError(`file changed during read: ${rel}`);
      }
      return bytes;
    }
    const buffer = Buffer.alloc(Math.max(0, Math.min(maxBytes, opened.size)));
    const start = fromEnd ? opened.size - buffer.length : 0;
    let offset = 0;
    while (offset < buffer.length) {
      const read = readSync(fd, buffer, offset, buffer.length - offset, start + offset);
      if (read === 0) break;
      offset += read;
    }
    return buffer.subarray(0, offset);
  } finally {
    closeSync(fd);
  }
}

export function writeFileInside(root: string, rel: string, data: string, mode = 0o644): void {
  const target = resolveInside(root, rel);

  let existing;
  try {
    existing = lstatSync(target);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  if (existing !== undefined) {
    if (existing.isSymbolicLink()) throw new PathEscapeError(`symlink rejected: ${rel}`);
    if (!existing.isFile()) throw new PathEscapeError(`not a regular file: ${rel}`);
  }

  const parent = dirname(target);
  mkdirSync(parent, { recursive: true });

  const tmp = join(parent, `.${basename(target)}.${randomBytes(6).toString("hex")}.tmp`);
  try {
    const fd = openSync(
      tmp,
      constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
      mode,
    );
    try {
      writeFileSync(fd, data, "utf8");
    } finally {
      closeSync(fd);
    }
    renameSync(tmp, target);
  } catch (error) {
    try {
      unlinkSync(tmp);
    } catch {
      // tmp may not exist
    }
    throw error;
  }
}

const WALK_SKIP = new Set([".git", "node_modules"]);
const MAX_WALK_ENTRIES = 200_000;

export function listEscapingSymlinks(root: string): { path: string; target: string }[] {
  const real = realRoot(root);
  const escaping: { path: string; target: string }[] = [];
  const stack: string[] = [real];
  let seen = 0;

  while (stack.length > 0) {
    const dir = stack.pop() as string;
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (seen >= MAX_WALK_ENTRIES) break;
      seen += 1;
      const full = join(dir, entry.name);
      if (entry.isSymbolicLink()) {
        let target: string;
        try {
          target = readlinkSync(full);
        } catch {
          continue;
        }
        const resolved = isAbsolute(target) ? target : resolve(dirname(full), target);
        if (isAbsolute(target) || !isInside(real, resolved)) {
          escaping.push({ path: relative(real, full), target });
        }
      } else if (entry.isDirectory() && !WALK_SKIP.has(entry.name)) {
        stack.push(full);
      }
    }
    if (seen >= MAX_WALK_ENTRIES) break;
  }

  escaping.sort((a, b) => a.path.localeCompare(b.path));
  return escaping;
}

export function removeSymlink(root: string, relPath: string): void {
  const parent = resolveInside(root, dirname(relPath));
  const target = join(parent, basename(relPath));
  const stats = lstatSync(target);
  if (!stats.isSymbolicLink()) {
    throw new PathEscapeError(`not a symlink: ${relPath}`);
  }
  unlinkSync(target);
}
