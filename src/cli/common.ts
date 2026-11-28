import { execFileSync } from "node:child_process";
import { realRoot } from "../core/safefs.ts";
import type { CliIo } from "./init.ts";

/** Canonical repo root for the current working directory, or null when it is not a git repo. */
export function resolveRepo(io: CliIo): string | null {
  let toplevel: string;
  try {
    toplevel = execFileSync("git", ["-C", io.cwd, "rev-parse", "--show-toplevel"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    return null;
  }
  try {
    return realRoot(toplevel);
  } catch {
    return null;
  }
}
