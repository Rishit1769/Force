import { createHash } from "node:crypto";
import { lstatSync, readFileSync, statSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";
import { forceHome } from "./paths.ts";

export const BUNDLED_WORKFLOW = fileURLToPath(new URL("../../workflow/WORKFLOW.md", import.meta.url));
export const SPEC_TEMPLATE = fileURLToPath(new URL("../../workflow/dream_build.template.md", import.meta.url));
const MAX_BYTES = 256 * 1024;

export interface Workflow {
  source: "FORCE_WORKFLOW" | "user" | "bundled";
  path: string;
  text: string;
  sha256: string;
}

export class WorkflowError extends Error {}

function load(source: Workflow["source"], path: string): Workflow {
  let text: string;
  try {
    const stat = statSync(path);
    if (!stat.isFile()) throw new Error("not a regular file");
    if (stat.size > MAX_BYTES) throw new Error("larger than 256 KiB");
    text = readFileSync(path, "utf8");
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    const reason = code === "ENOENT" ? "file not found" : code === "EACCES" || code === "EPERM"
      ? "permission denied" : (error as Error).message;
    throw new WorkflowError(`Workflow file (${source}) cannot be used: ${path}: ${reason}.`);
  }
  if (!text.trim()) throw new WorkflowError(`Workflow file (${source}) is empty: ${path}.`);
  return { source, path, text, sha256: createHash("sha256").update(text).digest("hex") };
}

/**
 * FORCE_WORKFLOW, then $FORCE_HOME/workflow.md, then the bundled file. A file
 * that was configured but cannot be used is an error; it never falls through.
 */
export function resolveWorkflow(env: NodeJS.ProcessEnv = process.env): Workflow {
  const explicit = env.FORCE_WORKFLOW;
  if (explicit !== undefined && explicit !== "") {
    if (!isAbsolute(explicit)) throw new WorkflowError(`FORCE_WORKFLOW must be an absolute path: ${explicit}`);
    return load("FORCE_WORKFLOW", explicit);
  }
  const user = join(forceHome(), "workflow.md");
  try {
    lstatSync(user); // a dangling symlink counts as configured
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return load("bundled", BUNDLED_WORKFLOW);
  }
  return load("user", user);
}
