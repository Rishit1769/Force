import { randomUUID } from "node:crypto";
import { copyFileSync, mkdirSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { readFileInside, writeFileInside } from "../safefs.ts";
import type { Registry } from "../registry.ts";

export const PROJECT_RUNNER = "docs/review/runs/run-ds.sh";
export const PROJECT_RUNNER_CONTENT = [
  "#!/bin/bash",
  "# FORCE-generated worker runner v2.",
  'case "${FORCE_WORKER_RUNNER:-}" in',
  '  /*) exec /bin/bash "$FORCE_WORKER_RUNNER" "$@" ;;',
  '  *) printf "%s\\n" "FORCE requires an active run with a verified worker launcher." >&2; exit 97 ;;',
  "esac",
  "",
].join("\n");

function legacyRunner(repo: string): string {
  return [
    "#!/bin/bash",
    "# FORCE-generated. Runs one DeepSeek worker via ds in the isolated FORCE runtime.",
    'cd "' + repo + '"',
    'ds "$(cat "$1")" > "$2" 2>&1',
    'echo "EXIT=$?" >> "$2"',
    "",
  ].join("\n");
}

export function refreshProjectRunner(repo: string, home: string, id: string, reg: Registry): string | null {
  const current = readFileInside(repo, PROJECT_RUNNER);
  if (current === null) {
    writeFileInside(repo, PROJECT_RUNNER, PROJECT_RUNNER_CONTENT, 0o755);
    return null;
  }
  if (current !== legacyRunner(repo)) return null;
  const backup = join("backups", id, "run-ds.sh." + randomUUID());
  writeFileInside(home, backup, current, 0o600);
  const backupPath = join(home, backup);
  reg.addBackup({ projectId: id, file: PROJECT_RUNNER, backupPath });
  writeFileInside(repo, PROJECT_RUNNER, PROJECT_RUNNER_CONTENT, 0o755);
  return backupPath;
}

function shellQuote(text: string): string {
  return "'" + text.replaceAll("'", "'\\''") + "'";
}

export function installWorkerLauncher(root: string, dir: string, env: Record<string, string>, probe: string): string {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const launcher = join(dir, "run-worker.sh");
  for (const [source, target] of [["run-worker.sh", launcher], ["bin/ds", join(dir, "ds")]]) {
    copyFileSync(join(root, "runtime", source), target);
  }
  const hermes = env.FORCE_HERMES_BIN;
  if (!isAbsolute(hermes) || !isAbsolute(env.FORCE_DS_BIN)) throw new Error("Worker client paths must be absolute.");
  writeFileInside(dir, "hermes", "#!/bin/bash\nexec " + shellQuote(hermes) + ' "$@"\n', 0o700);
  writeFileInside(dir, "worker.env", Object.entries(env)
    .map(([key, value]) => "export " + key + "=" + shellQuote(value)).join("\n") +
    "\nexport PATH=" + shellQuote(dir + ":" + env.FORCE_CLIENT_PATH) + "\n", 0o600);
  writeFileInside(dir, "probe.txt", probe + "\n", 0o600);
  return launcher;
}
