# FORCE end-to-end report (2026-11-28)

> **Retired architecture.** This report describes the Docker/gateway/proxy isolation that FORCE no longer uses. FORCE now runs workers on the host with no hard isolation; see README.md.

> Historical verification for the original implementation. See [architecture](architecture.md) and [execution behaviour](guarantees.md) for current behavior.

The disposable repos live under `/private/tmp/claude-501/force-e2e/`, outside the FORCE repo and every real project. Each repo was given the 3-phase `wordstat` spec (`tests/live/fixtures/wordstat-spec.md`). Every spec was approved explicitly through `force init` in a pty with `APPROVE`.

## Runs (from `~/.force/force.db`)
| Project | Orchestrator / model | Outcome | Notes |
|---|---|---|---|
| claude-wordstat | claude / claude-opus-5-5 | blocked → blocked → **completed** (4.5 min) | run 1: guardian caught a Hermes plugin auto-install (fixed); run 2: the orchestrator itself reported `BLOCKED` (git unusable under the gitconfig deny; fixed with a per-run identity); run 3: P1–P3 delegated to 3 isolated workers, 3 commits, 18 tests, FORCE in-container verification passed |
| codex-wordstat | codex / gpt-6.2-sol | failed (duplicate `-p` argv, fixed) → **completed** (6.1 min) | ran **concurrently** with claude-wordstat; 4 commits, in-container verification passed |
| fail-inject | claude | **completed** | ran after the healed network injection |
| fail2 | claude | blocked (Docker-unavailable injection) → **completed** | a second `force claude` during the run was refused: `locked by claude pid 47528` |
| fail3 | claude | **interrupted** (SIGTERM to force, exit 143) → **completed** | resume: reconciled report (hash ok, dirty files, a killed worker's out file listed as an interrupted leftover), same session resumed (`resumed_session=1`) |

## Acceptance criteria matrix
| AC | Status | Evidence |
|---|---|---|
| AC-1 init / idempotent | ✅ | tests/init.test.ts; host run (no mtime changes) |
| AC-1a TTY approval | ✅ | non-TTY and FORCE_RUN_ID refused; pty `APPROVE` → ready; `yes` → not approved |
| AC-2 scan excludes secrets | ✅ | tests/scan.test.ts |
| AC-3 managed docs preserve | ✅ | tests/manageddocs.test.ts; host run |
| AC-4 hash change refuses | ✅ | tests/launch.test.ts |
| AC-5 lock / concurrency | ✅ | live `locked by claude pid …`; concurrent projects ran |
| AC-6 recovery | ✅ | live fail3 interrupt → resume → completed |
| AC-6a headless events | ✅ | events.jsonl redacted, session ids stored (dashboard Orchestrators) |
| AC-6b denial → blocked, no bypass argv | ✅ | live run 2 (BLOCKED line), assertNoBypass in tests |
| AC-7 dashboard security | ✅ | loopback bind, Host evil→403, POST→405 |
| AC-7a single instance / browser | ✅ | reuse → "already running", 1 process; port held → exit 1 |
| AC-8 redaction | ✅ | real key literal found in 0 files across runs, logs and repos |
| AC-9 all pages render | ✅ | 13 pages over live data; "Unavailable" states unit-tested |
| AC-10 Claude e2e | ✅ | claude-wordstat, fail-inject, fail2, fail3 completed |
| AC-11 Codex e2e | ✅ | codex-wordstat completed |
| AC-12 globals unchanged | ✅ | ~/.claude mtimes 11-17/11-22; ~/.codex only the approved cleanup; ~/.hermes checksums equal |
| AC-13 no hardcoded paths | ✅ | `grep -rE '<private-project-names>' src dashboard/app dashboard/lib` → none |
| AC-14 security re-run | ✅ | security-report.md §1–2 (25/25 + orchestrator matrix) |
| AC-15 isolation gate fail-closed | ✅ | Docker-down / non-internal network / mid-run mutation |
| AC-16 symlink sweep | ✅ | live: `-> /` and `-> ../` removed; shim `..` bug found and fixed |

## Not covered or partial
- **Worker failure recovery** was exercised only as a worker killed with its orchestrator (fail3). A worker crashing while the orchestrator lives is the orchestrator's job under WORKFLOW.md and was not separately injected.
- **Orchestrator context-limit handoff** was not demonstrated. Recovery depends on reconciliation and session resume, which were demonstrated.
- **Dashboard-offline development:** every e2e build except the last ones ran with no dashboard running. The dashboard is never on the execution path.

## Usage (real data)
- OpenCode Go quota after all work: rolling 3%, weekly 74%, monthly 63%.
- DeepSeek worker sessions by FORCE project home, from each `state.db`:

| Home | Sessions | Input tokens | Output tokens | Cache read | API calls | Tool calls |
|---|---|---|---|---|---|---|
| FORCE self-build (8556ba8b8e9f) | 21 | 1.16 M | 465 k | 35.8 M | 554 | 745 |
| claude-wordstat | 16 | 131 k | 26 k | 1.14 M | 134 | 147 |
| codex-wordstat | 9 | 82 k | 20 k | 825 k | 68 | 70 |
| e2e others (3 homes) | 14 | 132 k | 39 k | 955 k | 126 | 152 |
