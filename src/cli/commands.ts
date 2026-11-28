export type CommandFn = (args: string[]) => Promise<number>;

function notImplemented(name: string): CommandFn {
  return async () => {
    process.stderr.write(`force ${name}: not implemented yet\n`);
    return 1;
  };
}

export const COMMANDS: Record<string, CommandFn> = {
  init: notImplemented("init"),
  "claude.md": notImplemented("claude.md"),
  "agents.md": notImplemented("agents.md"),
  claude: notImplemented("claude"),
  codex: notImplemented("codex"),
  status: notImplemented("status"),
  dashboard: notImplemented("dashboard"),
};
