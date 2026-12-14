# Changelog

## 0.1.0-alpha.1 (unreleased)

First public version.

- CLI: `init`, `claude.md`, `agents.md`, `claude`, `codex`, `status`,
  `recover-worker`, `dashboard`.
- Hash-bound specification approval, persistent plans and independent verification.
- Worker lanes, locks, stale-lock recovery and interrupted-run recovery.
- Read-only execution workstation with eight screens: worker-lane timeline,
  dependency graph, command network with replay, worker sessions, execution
  inspector, lock registry, log viewer and plan explorer.
- Execution modes: `checked` (default), `unattended` (opt-in) and experimental
  `container`, explained by `force modes`. Unsupported combinations and unknown
  options are refused. Checked mode has no workers.
- Container mode network policy limited to the model provider (`provider`).
- Installable as a compiled package built with `pnpm pack:release`; not on npm.
- Allowlisted environments for agents, workers and verification commands.
- MCP stdio servers for the orchestrator from `mcp.servers` in
  `~/.force/config.json`; not passed to workers, verification commands or
  container runs.
- Worker web and browser tools off unless enabled.
- Bundled workflow and specification templates, with `FORCE_WORKFLOW` and
  `~/.force/workflow.md` overrides.
- The earlier per-worker Docker isolation was removed before this release.

Known limits: the command network has been tested with Claude Code records only as
fixtures and has not been watched during a live run, no complete run with real
agents has been repeated for this release, the dashboard has been checked with
seeded data in Chromium only, and container mode is experimental.

Private notes, agent logs, a package cache and a third-party image were removed
from the history before publication, so commit hashes differ from the original
development repository.
