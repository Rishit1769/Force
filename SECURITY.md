# Security

## Execution model

FORCE provides **no sandbox and no isolation**.

- Claude Code is launched with `--permission-mode bypassPermissions`.
- Codex is launched with `-s danger-full-access` and approval policy `never`.
- Workers run through Hermes with terminal, file, code execution, web and
  browser toolsets.
- All of them run as your user and inherit your environment variables.

An agent can therefore read your SSH keys, cloud credentials and other
repositories, change or delete files, and make network requests. Rules in the
prompt are instructions, not enforcement. Only run FORCE on specifications and
repositories you trust, preferably on a machine or account without sensitive
credentials.

## Dashboard

Loopback only, read-only, with Host and Origin checks and no authentication.
Do not expose it publicly. Remote access relies entirely on the access controls
of whatever proxy you put in front of it.

## Reporting a vulnerability

Use GitHub's private vulnerability reporting on this repository (Security →
Report a vulnerability). Please do not open a public issue.
