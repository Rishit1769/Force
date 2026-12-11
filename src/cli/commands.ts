import { cmdInit } from "./init.ts";
import { cmdAgentsMd, cmdClaudeMd } from "./manageddocs.ts";
import { cmdStatus } from "./status.ts";
import { cmdRecoverWorker } from "./recoverWorker.ts";
import { cmdDashboard } from "./dashboard.ts";
import { cmdLaunch, defaultLaunchIo } from "./launch.ts";
import { cmdContainer, runInContainer, wantsContainer } from "./container.ts";
import { cmdModes } from "./modes.ts";
import type { Orchestrator } from "../core/registry.ts";

export type CommandFn = (args: string[]) => Promise<number>;

function launcher(orch: Orchestrator): CommandFn {
  return (args) => wantsContainer(args, process.env)
    ? runInContainer(orch, args)
    : cmdLaunch(orch, args, defaultLaunchIo());
}

export const COMMANDS: Record<string, CommandFn> = {
  init: (args) => wantsContainer(args, process.env) ? runInContainer("init", args) : cmdInit(args),
  "claude.md": cmdClaudeMd,
  "agents.md": cmdAgentsMd,
  claude: launcher("claude"),
  codex: launcher("codex"),
  status: (args) => wantsContainer(args, process.env) ? runInContainer("status", args) : cmdStatus(args),
  "recover-worker": cmdRecoverWorker,
  dashboard: cmdDashboard,
  container: (args) => cmdContainer(args),
  modes: (args) => cmdModes(args),
};
