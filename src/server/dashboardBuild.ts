import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { readFileBytesInside } from "../core/safefs.ts";

export const BASE_CSP =
  "default-src 'self'; connect-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; " +
  "script-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'";

/** CSP hashes use the HTML parser's newline normalization for script text. */
export function htmlScriptHashes(html: string): string[] {
  const hashes = new Set<string>();
  for (const script of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi)) {
    if (/(?:^|\s)src\s*=/i.test(script[1])) continue;
    const text = script[2].replace(/\r\n?/g, "\n");
    hashes.add("'sha256-" + createHash("sha256").update(text, "utf8").digest("base64") + "'");
  }
  return [...hashes].sort();
}

export function htmlPolicy(body: Buffer | string): string {
  const hashes = htmlScriptHashes(body.toString());
  return BASE_CSP.replace("script-src 'self'", ["script-src 'self'", ...hashes].join(" "));
}

export interface DashboardBuild {
  id: string;
  files: ReadonlyMap<string, Buffer>;
}

/** Snapshot one export so a rebuild cannot mix HTML, RSC payloads and chunks. */
export function loadDashboardBuild(directory: string | undefined): DashboardBuild {
  const files = new Map<string, Buffer>();
  const digest = createHash("sha256");
  if (directory && existsSync(directory)) {
    const stack = [""];
    let count = 0;
    while (stack.length > 0) {
      const rel = stack.pop()!;
      for (const entry of readdirSync(join(directory, rel), { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
        if (++count > 5000) throw new Error("Dashboard export exceeds 5000 entries.");
        if (entry.isSymbolicLink()) throw new Error("Dashboard export contains a symlink.");
        const path = rel ? rel + "/" + entry.name : entry.name;
        if (entry.isDirectory()) stack.push(path);
        else if (entry.isFile()) {
          const bytes = readFileBytesInside(directory, path);
          if (bytes === null) throw new Error("Dashboard export changed while loading; retry after the build completes.");
          files.set(path, bytes);
        }
      }
    }
  }
  if (directory && existsSync(directory) && !files.has("index.html")) {
    throw new Error("Incomplete dashboard export; finish the production build first.");
  }
  // Reject a partially written Next export rather than launching a broken frontend.
  for (const [path, bytes] of files) {
    if (!path.endsWith(".html")) continue;
    for (const match of bytes.toString("utf8").matchAll(/(?:src|href)="(\/_next\/[^"?#]+)[^"]*"/g)) {
      if (!files.has(match[1].slice(1))) throw new Error("Incomplete dashboard export; finish the production build first.");
    }
  }
  for (const [path, bytes] of [...files].sort(([a], [b]) => a.localeCompare(b))) {
    digest.update(path).update("\0").update(createHash("sha256").update(bytes).digest());
  }
  return { id: digest.digest("hex"), files };
}

// Evaluated when the code loads, so an old process cannot claim the new revision.
const here = dirname(fileURLToPath(import.meta.url));
export const DASHBOARD_REVISION = createHash("sha256")
  .update(readFileSync(join(here, "api.ts")))
  .update(readFileSync(join(here, "activity.ts")))
  .update(readFileSync(join(here, "metrics.ts")))
  .update(readFileSync(join(here, "workerMetrics.ts")))
  .update(readFileSync(join(here, "workstation.ts")))
  .update(readFileSync(join(here, "..", "core", "activity.ts")))
  .update(readFileSync(join(here, "..", "core", "workerLock.ts")))
  .update(readFileSync(join(here, "..", "core", "workerProtocol.ts")))
  .update(readFileSync(join(here, "dashboardBuild.ts")))
  .update(readFileSync(join(here, "..", "cli", "dashboard.ts")))
  .digest("hex");
