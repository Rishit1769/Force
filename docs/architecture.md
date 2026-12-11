# Architecture

```mermaid
flowchart TD
    H[Human] -->|approves dream_build.md| CLI[force CLI]
    CLI -->|preflight, reconcile, prompt| O[Orchestrator: Claude Code or Codex]
    O -->|writes| P[(Implementation plan)]
    O -->|brief| L[Per-run worker launcher]
    L -->|lane + task lock| W[Worker: Hermes, OpenCode Go]
    W -->|edits| R[(Git repository)]
    O -->|reviews, commits| R
    CLI -->|reruns checks in a fresh clone| R
    CLI --> S[(~/.force state)]
    L --> S
    D[Loopback dashboard] -->|reads| S
    D -->|reads| R
```

Everything runs on one machine as the invoking user. The fresh clone used for
verification checks reproducibility; it is not a security boundary.

## Components

| Path | Responsibility |
|---|---|
| `src/cli/` | Commands: registration, approval, launch, status, recovery, dashboard |
| `src/core/spec.ts`, `plan.ts`, `prompts.ts` | Specification parsing, plan validation, orchestrator prompt |
| `src/core/verification.ts`, `reconcile.ts` | Independent verification and interrupted-run recovery |
| `src/core/workerLanes.ts`, `workerLock.ts`, `workerProtocol.ts` | Lanes, locks, launcher compatibility |
| `src/core/registry.ts` | SQLite registry of projects, approvals, runs and receipts |
| `src/core/safefs.ts`, `scan.ts`, `redact.ts` | Repository-confined file access, scanning, log redaction |
| `src/core/collectors/`, `activity.ts`, `telemetry.ts` | Evidence collection for the dashboard |
| `src/server/` | Read-only HTTP and event-stream API |
| `runtime/domain-worker.ts` | Worker process, copied into each run |
| `dashboard/` | Next.js static front end |

## Scheduling

FORCE validates phase dependencies and rejects cycles. The orchestrator decides
what to delegate and when. FORCE enforces exclusivity per lane and per task.

The plan format is described in [implementation-plan.md](implementation-plan.md).
