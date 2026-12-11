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

Workers are disabled because Hermes decides its own approvals and FORCE cannot
apply Claude Code's checks to it. Verification commands are written by the agent
and run by FORCE itself, so each one is shown and needs `y` at a terminal.
Without a terminal the run ends blocked.

Git hooks and your test tooling still run as you. This mode narrows what happens
without your consent; it does not contain it.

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
  "container": { "image": "force-agent:0.1.0-alpha.1", "network": "bridge", "memory": "4g", "cpus": "2" }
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

- the repository at `/workspace`, with `.git/hooks` and `.git/config` read-only;
- `~/.force/containers/<project-id>/` for FORCE state and the agent's home;
- your user ID, no capabilities, `no-new-privileges`, a read-only root
  filesystem, and limits of 512 processes, 4 GB and 2 CPUs by default;
- the orchestrator's own credential variables, plus forwarded names;
- no other host path and no Docker socket.

Limits:

- **No workers.** The image does not include Hermes.
- **Network is open** on the default `bridge`. `container.network` can name a
  Docker network that restricts egress, or `none`, which also blocks the model
  API. `host` is refused.
- A hostile agent can move `.git` aside and replace it. FORCE compares `.git`,
  its config and hooks after the run and warns; inspect before using Git.
- Anything written to the repository can run on your host later, for example a
  package script. Review changes before running them.
- Host credential stores such as the macOS keychain are not available, so use an
  API key or token.
- The dashboard does not show container runs.
- Linked worktrees and submodules are not supported.

Verified with real Docker: the mount, privilege and limit restrictions, `init`,
`status`, and a launch up to the agent's login prompt, and the test suite on
Linux. No agent has completed a task in this mode yet, which is why it is marked
experimental.

### Why Docker isolation was removed before

The commit "Simplify FORCE to one local host-execution architecture" records what
was removed (per-worker containers, egress proxy, per-project gateways) but not
why. The commits before it repair repeated launch failures. Container mode takes
a different shape: one container around everything, with nothing to coordinate
between host and container.
