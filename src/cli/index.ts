import { readFileSync, realpathSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { COMMANDS } from "./commands.ts";

const HERE = dirname(fileURLToPath(import.meta.url));
const PKG_PATH = join(HERE, "..", "..", "package.json");

export const HELP = `force <command>

Commands:
  init        Register this repository and record dream_build.md (approval happens here)
  claude.md   Write the FORCE-managed section of CLAUDE.md
  agents.md   Write the FORCE-managed section of AGENTS.md
  claude      Run Claude Code headless as orchestrator
  codex       Run Codex headless as orchestrator
  status      Show project state
  recover-worker  Inspect or recover named worker locks (dry-run by default)
  dashboard   Open the local dashboard (http://127.0.0.1:4777)
  container   'container build' creates the image for container mode (experimental)
  modes       Explain execution modes, their risks and your current settings

Run options (claude, codex):
  --checked      Claude Code permission checks, no workers (default; not for codex)
  --unattended   Bypass permission checks on this host and delegate to workers
  --container    Run in an unprivileged container, no workers (experimental;
                 also accepted by init and status)
  --fresh        Start a new agent session
  --yes          Continue when the worker quota is nearly used up

force version   Print the version
`;

export function version(): string {
  const pkg = JSON.parse(readFileSync(PKG_PATH, "utf8")) as { version?: string };
  if (typeof pkg.version !== "string") throw new Error(`No version in ${PKG_PATH}`);
  return pkg.version;
}

export async function main(argv: string[]): Promise<number> {
  const [first, ...rest] = argv;
  if (first === undefined || first === "help" || first === "--help" || first === "-h") {
    process.stdout.write(HELP);
    return 0;
  }
  if (first === "version" || first === "--version" || first === "-v") {
    process.stdout.write(`force ${version()}\n`);
    return 0;
  }
  const command = COMMANDS[first];
  if (command === undefined) {
    process.stderr.write(`Unknown command: ${first}. Run 'force help'.\n`);
    return 2;
  }
  return command(rest);
}

function isCliEntry(): boolean {
  const invoked = process.argv[1];
  if (invoked === undefined) return false;
  try {
    const real = realpathSync(invoked);
    if (real === realpathSync(fileURLToPath(import.meta.url))) return true;
    return real === realpathSync(join(HERE, "..", "..", "bin", "force"));
  } catch {
    return false;
  }
}

if (isCliEntry()) {
  process.exitCode = await main(process.argv.slice(2));
}
