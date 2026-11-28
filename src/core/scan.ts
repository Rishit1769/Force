import { execFileSync } from "node:child_process";
import { lstatSync } from "node:fs";
import { extname, sep } from "node:path";
import { readFileInside, resolveInside } from "./safefs.ts";

export interface ScanResult {
  files: number;
  bytes: number;
  byExt: Record<string, number>;
  stack: string[];
  testCommand: string | null;
  truncated: boolean;
}

const MAX_FILES = 20_000;
const MAX_BUFFER = 64 * 1024 * 1024;

const EXCLUDED_DIRS = new Set([
  ".git",
  "node_modules",
  ".venv",
  "venv",
  "vendor",
  "dist",
  "build",
  ".next",
  "__pycache__",
]);

const SECRET_PATTERNS: RegExp[] = [
  /^\.env$/i,
  /^\.env\./i,
  /\.pem$/i,
  /\.key$/i,
  /\.p12$/i,
  /^id_rsa/i,
  /credentials/i,
  /secret/i,
  /^\.npmrc$/i,
  /^\.netrc$/i,
];

function hasExcludedDir(path: string): boolean {
  const parts = path.split("/");
  parts.pop();
  return parts.some((part) => EXCLUDED_DIRS.has(part));
}

function isSecretName(path: string): boolean {
  const base = path.slice(path.lastIndexOf("/") + 1);
  return SECRET_PATTERNS.some((pattern) => pattern.test(base));
}

function rootFileKind(root: string, name: string): "file" | "other" | "missing" {
  try {
    const stats = lstatSync(root + sep + name);
    return stats.isFile() ? "file" : "other";
  } catch {
    return "missing";
  }
}

export function safeScan(root: string): ScanResult {
  const output = execFileSync("git", ["-C", root, "-c", "core.fsmonitor=false", "ls-files", "-co", "--exclude-standard", "-z"], {
    maxBuffer: MAX_BUFFER,
    encoding: "utf8",
  });
  const entries = output.split("\0").filter((entry) => entry !== "");

  let files = 0;
  let bytes = 0;
  const byExt: Record<string, number> = {};
  let truncated = false;

  for (let i = 0; i < entries.length; i += 1) {
    if (files >= MAX_FILES) {
      truncated = true;
      break;
    }
    const entry = entries[i];
    if (hasExcludedDir(entry) || isSecretName(entry)) continue;
    let stats;
    try {
      stats = lstatSync(resolveInside(root, entry));
    } catch {
      continue;
    }
    if (!stats.isFile()) continue;
    files += 1;
    bytes += stats.size;
    const ext = extname(entry).toLowerCase();
    byExt[ext] = (byExt[ext] ?? 0) + 1;
  }

  const stack: string[] = [];
  if (rootFileKind(root, "package.json") === "file") stack.push("node");
  if (
    rootFileKind(root, "pyproject.toml") === "file" ||
    rootFileKind(root, "requirements.txt") === "file"
  ) {
    stack.push("python");
  }
  if (rootFileKind(root, "go.mod") === "file") stack.push("go");
  if (rootFileKind(root, "Cargo.toml") === "file") stack.push("rust");

  let testCommand: string | null = null;
  const manifest = readFileInside(root, "package.json");
  if (manifest !== null) {
    let scriptsTest: unknown;
    try {
      const parsed: unknown = JSON.parse(manifest);
      if (typeof parsed === "object" && parsed !== null) {
        const scripts = (parsed as { scripts?: unknown }).scripts;
        if (typeof scripts === "object" && scripts !== null) {
          scriptsTest = (scripts as { test?: unknown }).test;
        }
      }
    } catch {
      scriptsTest = undefined;
    }
    if (typeof scriptsTest === "string" && scriptsTest.trim() !== "") {
      testCommand =
        rootFileKind(root, "pnpm-lock.yaml") === "file" ? "pnpm test" : "npm test";
    }
  }
  if (testCommand === null && rootFileKind(root, "pyproject.toml") === "file") {
    testCommand = "pytest";
  }

  return { files, bytes, byExt, stack, testCommand, truncated };
}
