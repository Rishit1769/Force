# Changelog

## 0.1.0 (unreleased)

First public version.

- CLI: `init`, `claude.md`, `agents.md`, `claude`, `codex`, `status`,
  `recover-worker`, `dashboard`.
- Hash-bound specification approval, persistent plans and independent verification.
- Worker lanes, locks, stale-lock recovery and interrupted-run recovery.
- Read-only execution workstation: worker-lane timeline, dependency graph, worker
  sessions, execution inspector, lock registry, log viewer and plan explorer.
- Host execution only. The earlier Docker isolation was removed before this release.

Private notes, agent logs, a package cache and a third-party image were removed
from the history before publication, so commit hashes differ from the original
development repository.
