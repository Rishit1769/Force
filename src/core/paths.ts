import { createHash } from "node:crypto";
import { homedir } from "node:os";
import { join } from "node:path";

export function forceHome(): string {
  const override = process.env.FORCE_HOME;
  return override !== undefined && override !== "" ? override : join(homedir(), ".force");
}

export function projectId(realRepoPath: string): string {
  return createHash("sha256").update(realRepoPath).digest("hex").slice(0, 12);
}
