import { cmdInit } from "./init.ts";
import { cmdAgentsMd, cmdClaudeMd } from "./manageddocs.ts";
import { cmdStatus } from "./status.ts";

export type CommandFn = (args: string[]) => Promise<number>;

function notImplemented(name: string): CommandFn {
  return async () => {
    process.stderr.write(`force ${name}: not implemented yet\n`);
    return 1;
  };
}

export const COMMANDS: Record<string, CommandFn> = {
  init: cmdInit,
  "claude.md": cmdClaudeMd,
  "agents.md": cmdAgentsMd,
  claude: notImplemented("claude"),
  codex: notImplemented("codex"),
  status: cmdStatus,
  dashboard: notImplemented("dashboard"),
};
