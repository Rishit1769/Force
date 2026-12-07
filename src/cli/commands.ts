import { cmdInit } from "./init.ts";
import { cmdAgentsMd, cmdClaudeMd } from "./manageddocs.ts";
import { cmdStatus } from "./status.ts";
import { cmdRecoverWorker } from "./recoverWorker.ts";
import { cmdDashboard } from "./dashboard.ts";
import { cmdLaunch, defaultLaunchIo } from "./launch.ts";
import type { Orchestrator } from "../core/registry.ts";

export type CommandFn = (args: string[]) => Promise<number>;

function launcher(orch: Orchestrator): CommandFn {
  return (args) => cmdLaunch(orch, args, defaultLaunchIo());
}

export const COMMANDS: Record<string, CommandFn> = {
  init: cmdInit,
  "claude.md": cmdClaudeMd,
  "agents.md": cmdAgentsMd,
  claude: launcher("claude"),
  codex: launcher("codex"),
  status: cmdStatus,
  "recover-worker": cmdRecoverWorker,
  dashboard: cmdDashboard,
};
