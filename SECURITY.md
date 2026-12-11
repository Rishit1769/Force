# Security

## Execution model

FORCE runs coding agents. Its default narrows what they can do without your
consent; none of its host modes isolates them.

| Mode | What limits the agent |
|---|---|
| `checked` (default, Claude Code only) | Claude Code's permission checks; workers disabled |
| `unattended` (opt-in) | nothing |
| `container` (opt-in, experimental) | an unprivileged container around the whole run |

In unattended mode Claude Code is launched with `bypassPermissions`, Codex with
`danger-full-access`, and Hermes workers have terminal, file and code execution
tools. All of them run as your user. They can read SSH keys, credential files,
`~/.hermes/.env` and other repositories, change or delete files, edit FORCE's own
approvals and configuration, and use the network. Rules in the prompt are
instructions, not enforcement.

## What environment filtering does and does not do

FORCE passes each process an allowlisted environment. That stops casual
inheritance of unrelated tokens. It is **not** filesystem or network isolation:
a process running as your user can still read the files where credentials are
stored, and in some cases inspect other processes' environments.

## Residual exposure by mode

- **Checked:** your own Claude Code allow rules apply and may be broad. Git hooks
  run on commit. Verification commands run as you after you confirm each one.
- **Unattended:** everything your user can reach.
- **Container:** the repository (including Git history) and state directory are
  writable, the credentials passed in are readable, and the network is open
  unless you set `container.network` to `provider` or `none`. Read-only Git hooks
  and config are tamper protection, not a boundary, and files the agent writes
  can run on your host later. See
  [docs/execution.md](docs/execution.md#container-mode-experimental).

Run unattended mode only with specifications and repositories you trust,
preferably on a machine or account without sensitive credentials.

## Dashboard

Loopback only, read-only, with Host and Origin checks and no authentication.
Do not expose it publicly. Remote access relies entirely on the access controls
of whatever proxy you put in front of it.

## Reporting a vulnerability

Use GitHub's private vulnerability reporting on this repository (Security →
Report a vulnerability). Please do not open a public issue.
