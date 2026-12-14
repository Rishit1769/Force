# Execution modes, environment and workflow

None of the host modes is a sandbox. Read [SECURITY.md](../SECURITY.md) first.

## Execution modes

| Mode | Select with | Orchestrator permissions | Workers |
|---|---|---|---|
| `checked` (default) | nothing, or `--checked` | Claude Code's own checks | none |
| `unattended` | `--unattended` | bypassed | Hermes domain lanes |
| `container` (experimental) | `--container` | bypassed inside the container | none |

Precedence: command-line flag, then `FORCE_EXECUTION_MODE`, then
`execution.mode` in `~/.force/config.json`, then `checked`. Repository files are
never consulted.

### Checked

Claude Code only. It runs with `--permission-mode acceptEdits` and your user
settings (repository settings are excluded). Edits in the repository and the
plan directory, and `git add`, `commit`, `status`, `diff` and `log`, are
allowed. Anything else, including running tests, follows the permission rules in
your own Claude Code settings; a denied call is reported as blocked. Add narrow
allow rules there if the agent should run your test command.

Workers are disabled; see [why checked mode has no workers](#why-checked-mode-has-no-workers). Verification commands are written by the agent
and run by FORCE itself, so each one is shown and needs `y` at a terminal.
Without a terminal the run ends blocked.

Git hooks and your test tooling still run as you. This mode narrows what happens
without your consent; it does not contain it.

Run `force modes` for a summary with your current settings.

#### Why checked mode has no workers

FORCE's workers are Hermes processes. Run headless, Hermes applies its own
approval settings: it gates commands that match its dangerous-command patterns,
not each tool call, and does not gate ordinary file writes. FORCE cannot make it
enforce Claude Code's permission rules, so starting workers in checked mode
would run unchecked agents under a mode that promises checks. The Codex sandbox
is no substitute: it blocks the process inspection FORCE's worker locks need.
Claude Code's own subagents do inherit the session's permission mode and could
be a route to delegation in checked mode; this has not been built or verified.

#### Codex

Checked mode is not available for Codex: its workspace sandbox does not allow
writes to `.git`, and FORCE requires commits.

This mode is covered by fixture tests, not yet by a live Claude Code run.

### Unattended

The original FORCE behaviour, for machines and repositories you trust. Claude
Code runs with `bypassPermissions`; Codex with `danger-full-access` and approval
policy `never`. Agents act as your user. To keep it as your default:

```json
{ "execution": { "mode": "unattended" } }
```

in `~/.force/config.json`. An agent running unattended can edit that file and
anything else you can.

## Configuration file

`~/.force/config.json` (`$FORCE_HOME/config.json`). Every key is optional. An
unreadable file, invalid JSON or unknown key stops the command.

```json
{
  "execution": { "mode": "checked" },
  "env": { "forward": ["DATABASE_URL"] },
  "workers": { "webTools": false },
  "container": { "image": "force-agent:0.1.0-alpha.1", "network": "bridge", "memory": "4g", "cpus": "2" },
  "mcp": { "servers": { "executor": { "command": "executor", "args": ["mcp"] } } }
}
```

## Environment

Agents no longer inherit your whole environment.

| Process | Receives |
|---|---|
| all | `PATH`, `HOME`, `USER`, `LOGNAME`, `SHELL`, terminal, locale, `TMPDIR`, `XDG_*_HOME`, FORCE's per-run Git configuration |
| Claude Code | `ANTHROPIC_API_KEY`, `ANTHROPIC_AUTH_TOKEN`, `ANTHROPIC_BASE_URL`, `CLAUDE_CODE_OAUTH_TOKEN`, `CLAUDE_CONFIG_DIR`, `HERMES_HOME` |
| Codex | `OPENAI_API_KEY`, `OPENAI_BASE_URL`, `CODEX_API_KEY`, `CODEX_HOME`, `HERMES_HOME` |
| Hermes workers | `HERMES_HOME`, `OPENCODE_GO_API_KEY`, `OPENCODE_GO_BASE_URL` |
| verification commands | the shared set only |

Add names with `env.forward` or `FORCE_ENV_FORWARD=NAME1,NAME2`. A forwarded
variable reaches the orchestrator, workers and verification commands. If you rely
on proxy, cloud-provider (Bedrock, Vertex) or build variables, list them.

Hermes normally reads its key from `~/.hermes/.env`. If you export
`OPENCODE_GO_API_KEY` instead, forward it; it then also reaches the orchestrator.

Values of forwarded and credential-named variables, and entries of the Hermes
`.env`, are redacted from run logs and dashboard output. Redaction is by value
and pattern: transformed or partial values can get through.

## Worker web tools

Workers get `terminal,file,code_execution,todo`. Set `workers.webTools` to `true`
to add `web` and `browser`. Fetched pages are untrusted input that can try to
steer an agent. Turning the toolsets off does not block the network: a worker can
still use it from its terminal.

## MCP servers

`mcp.servers` in `~/.force/config.json` names stdio MCP servers for the
orchestrator. Claude Code gets them through `--mcp-config` (a JSON file in the
run directory, added to its own configuration rather than restricting it);
Codex gets the equivalent `-c mcp_servers.<name>.command`/`.args` options.
Workers and verification commands do not get them, and neither do container
runs, which read their own configuration.

```json
{ "mcp": { "servers": { "executor": { "command": "executor", "args": ["mcp"] } } } }
```

gives the orchestrator the Executor MCP server, which proxies your Executor
apps. `executor mcp` uses the local background Executor, or the hosted one you
signed in to with `executor login`. Executor keeps the service credentials, so
nothing needs to be added to `env.forward` for them. Executor's own approval
pauses still apply.

Each server starts as a child of the orchestrator and inherits its filtered
environment, so a server that needs a variable must have it listed in
`env.forward`. In checked mode, MCP tools follow your Claude Code permission
rules: add an allow rule such as `mcp__executor` to `~/.claude/settings.json`
or calls are denied.

Server names may contain letters, digits, `_` and `-` (up to 64 characters);
each entry takes a `command` string and an optional `args` list. The servers
come only from `~/.force/config.json`, never the repository, so a project
cannot widen its own permissions.

## Workflow file

The orchestrator follows the first of:

1. `FORCE_WORKFLOW`, an absolute path;
2. `~/.force/workflow.md` (`$FORCE_HOME/workflow.md`);
3. the bundled [workflow/WORKFLOW.md](../workflow/WORKFLOW.md).

A configured file that is missing, unreadable, empty, not a regular file or
over 256 KiB stops the launch. Each run keeps a read-only copy and records its
source and SHA-256 in `runtime.json`.

A specification template is at
[workflow/dream_build.template.md](../workflow/dream_build.template.md).

## Container mode (experimental)

```bash
force container build        # needs a running Docker engine
force init --container       # approval is stored separately for container runs
export ANTHROPIC_API_KEY=…   # or CLAUDE_CODE_OAUTH_TOKEN; for Codex, CODEX_API_KEY
force claude --container
force status --container
```

The image is built on your machine and downloads Claude Code and Codex, which
have their own terms. Do not redistribute it.

What the container gets:

- the repository at `/workspace`, **writable**, including history under `.git`;
- `.git` as its own mount, with `.git/hooks` and `.git/config` read-only, so they
  cannot be renamed aside;
- `~/.force/containers/<project-id>/` for FORCE state and the agent's home;
- your user ID, no capabilities, `no-new-privileges`, a read-only root
  filesystem, and limits of 512 processes, 4 GB and 2 CPUs by default;
- the orchestrator's own credential variables, plus forwarded names;
- no other host path and no Docker socket.

Limits:

- **No workers.** The image does not include Hermes.
- **Network is open** by default; see [network policy](#network-policy).
- The read-only mounts protect against editing hooks and config. They are not a
  security boundary: the agent can still rewrite commits and branches, edit
  submodule Git directories, or add files your tools execute. FORCE compares the
  main hooks and config after each run and warns if they differ.
- Anything written to the repository can run on your host later, for example a
  package script. Review changes before running them.
- The credentials you pass in are readable by the agent, which can use them and,
  with network access, send them elsewhere.
- Containers share the Docker VM's kernel. This is not a defence against a
  kernel or runtime escape.
- Host credential stores such as the macOS keychain are not available, so use an
  API key or token.
- The dashboard does not show container runs.
- Linked worktrees and submodules are not supported.

### Network policy

| `container.network` | `claude` and `codex` runs can reach |
|---|---|
| `bridge` (default) | anything the Docker VM can, including host services |
| `provider` | HTTPS to the model provider's hosts and `container.allowHosts` only |
| `none` | nothing, so the model API is unreachable |
| another Docker network name | whatever you configured on it |

`host` is refused. `init` and `status` get no network.

Under `provider` the agent sits on an internal Docker network and its only way
out is a small CONNECT proxy that accepts port 443 on listed hostnames:
`api.anthropic.com` for Claude Code; `api.openai.com`, `chatgpt.com` and
`auth.openai.com` for Codex; plus the host of `ANTHROPIC_BASE_URL` or
`OPENAI_BASE_URL`. Package registries are blocked unless you add them:

```json
{ "container": { "network": "provider", "allowHosts": ["registry.npmjs.org"] } }
```

An allowed host is still a place data can be sent. The proxy does not inspect
traffic.

Verified with real Docker: the mount, privilege and limit restrictions, the
refused `.git` rename, `init`, `status`, launches of both CLIs through the
`provider` policy as far as the provider rejecting an invalid key, and the test
suite on Linux. No agent has completed a task in this mode yet, which is why it is marked
experimental.

### Why Docker isolation was removed before

The commit "Simplify FORCE to one local host-execution architecture" records what
was removed (per-worker containers, egress proxy, per-project gateways) but not
why. The commits before it repair repeated launch failures. Container mode takes
a different shape: one container around everything, with nothing to coordinate
between host and container.
