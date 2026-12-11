/**
 * Environment allowlists for the processes FORCE starts. This narrows what is
 * handed over; it is not isolation. A process running as your user can still
 * read files, including credential files under your home directory.
 */
export type EnvRole = "claude" | "codex" | "worker" | "check";

const BASE = ["PATH", "HOME", "USER", "LOGNAME", "SHELL", "TERM", "COLORTERM", "NO_COLOR", "FORCE_COLOR",
  "LANG", "LANGUAGE", "TZ", "TMPDIR", "TMP", "TEMP",
  "XDG_CONFIG_HOME", "XDG_DATA_HOME", "XDG_CACHE_HOME", "XDG_STATE_HOME",
  // FORCE's per-run Git identity, so no process falls back to your global config.
  "GIT_CONFIG_GLOBAL", "GIT_CONFIG_NOSYSTEM"];

const ROLE: Record<EnvRole, string[]> = {
  claude: ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_BASE_URL", "CLAUDE_CODE_OAUTH_TOKEN",
    "CLAUDE_CONFIG_DIR", "HERMES_HOME"],
  codex: ["OPENAI_API_KEY", "OPENAI_BASE_URL", "CODEX_API_KEY", "CODEX_HOME", "HERMES_HOME"],
  worker: ["HERMES_HOME", "OPENCODE_GO_API_KEY", "OPENCODE_GO_BASE_URL"],
  check: [],
};

export function filterEnv(source: NodeJS.ProcessEnv, role: EnvRole, forward: string[] = []): NodeJS.ProcessEnv {
  const allowed = new Set([...BASE, ...ROLE[role], ...forward]);
  const result: NodeJS.ProcessEnv = {};
  for (const [name, value] of Object.entries(source)) {
    if (value !== undefined && (allowed.has(name) || name.startsWith("LC_"))) result[name] = value;
  }
  return result;
}

const SECRET_NAME = /(KEY|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL|AUTH|COOKIE|PRIVATE|DSN|_URL$)/i;

/** Values that must never reach logs: credential-looking variables and forwarded ones. */
export function secretValues(env: NodeJS.ProcessEnv, forward: string[] = []): string[] {
  const forwarded = new Set(forward);
  return Object.entries(env).flatMap(([name, value]) => {
    if (!value || value.length < 8) return [];
    if (/_URL$/i.test(name) && !forwarded.has(name) && !/\/\/[^/@\s]+@/.test(value)) return [];
    // Paths such as SSH_AUTH_SOCK are locations, and redacting them hides useful output.
    if (!forwarded.has(name) && (!SECRET_NAME.test(name) || value.startsWith("/"))) return [];
    return [value];
  });
}
