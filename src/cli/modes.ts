import { ConfigError, configPath, executionMode, loadConfig } from "../core/config.ts";
import { defaultIo, type CliIo } from "./init.ts";

export const MODES_GUIDE = `Execution modes

  Mode        Claude Code    Codex          Workers   What limits the agent
  checked     yes (default)  not supported  none      Claude Code's permission checks
  unattended  yes            yes            Hermes    nothing: it acts as your user
  container   yes            yes            none      an unprivileged container (experimental)

checked (default)
  Repository edits and local Git commits are allowed. Running tests or any other
  command needs an allow rule in your ~/.claude/settings.json. Verification
  commands are shown one by one and need 'y' in a terminal. Not a sandbox.
  No workers: Hermes decides its own approvals, so FORCE cannot apply checks.

unattended  (--unattended)
  The full multi-agent workflow. Permission checks are bypassed. Agents can read
  your SSH keys and credential files, change anything you can, and use the
  network. Use only with specifications and repositories you trust.

container  (--container, experimental)
  Needs Docker, 'force container build' and an API key or token. Sees the
  repository (writable) and its own state directory. Network is open unless
  container.network is "provider" or "none". No workers. The agent can still
  change repository files and history, so review before running anything.

Choose per run with a flag, or set a default:
  FORCE_EXECUTION_MODE=checked|unattended|container
  config.json: { "execution": { "mode": "unattended" } }

Worker web and browser tools are off. Enable them only on purpose:
  config.json: { "workers": { "webTools": true } }

MCP servers for the orchestrator (not workers):
  config.json: { "mcp": { "servers": { "executor": { "command": "executor", "args": ["mcp"] } } } }
`;

export async function cmdModes(args: string[], io: CliIo = defaultIo()): Promise<number> {
  if (args.length) {
    io.stderr.write("Usage: force modes\n");
    return 2;
  }
  try {
    const config = loadConfig(io.env);
    const mode = executionMode([], io.env, config);
    const source = io.env.FORCE_EXECUTION_MODE ? "FORCE_EXECUTION_MODE" : config.mode !== null ? "config.json" : "default";
    io.stdout.write(MODES_GUIDE + "\nCurrent settings\n" +
      `  mode:              ${mode} (${source})\n` +
      `  worker web tools:  ${config.webTools ? "on" : "off"}\n` +
      `  forwarded names:   ${config.forward.join(", ") || "none"}\n` +
      `  mcp servers:       ${Object.keys(config.mcpServers).join(", ") || "none"}\n` +
      `  config file:       ${configPath()}\n`);
    return 0;
  } catch (error) {
    if (!(error instanceof ConfigError)) throw error;
    io.stderr.write(error.message + "\n");
    return 3;
  }
}
