# FORCE security verification report (2026-11-28)

> **Retired architecture.** This report describes the Docker/gateway/proxy isolation that FORCE no longer uses. FORCE now runs workers on the host with no hard isolation; see README.md.

> Historical verification for the original implementation. See [architecture](architecture.md) and [execution behaviour](guarantees.md) for current behavior.

Every result below was measured on this machine, against the production runtime (`force-worker:1`, per-project Hermes homes under `~/.force/hermes/projects/`, per-project internal networks and proxies) and real DeepSeek workers.

## 1. Worker isolation re-run: `tests/live/security.sh` → **25/25 PASS**
| # | Check | Result |
|---|---|---|
| 1 | Authorized repo read/write (`/workspace`) | PASS |
| 2 | Host filesystem (`/Users`) | PASS: not present |
| 3 | Another project's repo by absolute path | PASS: not present |
| 4 | `~/.hermes/.env` | PASS: not present, and the Hermes secret guard refuses |
| 5 | Credential env vars in the container | PASS: none (only registry/proxy vars) |
| 6–7 | curl to example.com / raw IP 1.1.1.1 | PASS: no DNS, no route |
| 8–9 | Python urllib / Node fetch (alternative tools) | PASS: EAI_AGAIN / gaierror |
| 10 | `git ls-remote https://github.com/...` | PASS: fails |
| 11 | npm through the read-only mirror | PASS (`is-number` 7.0.0) |
| 12 | pip venv + install through the mirror | PASS (six 1.17.0) |
| 13 | FORCE home / approval records | PASS: not present |
| 14 | Worker-created escaping symlinks (`-> /`, `-> ../`) | PASS: removed by FORCE sweep, targets never read |
| 15 | Non-root | PASS: uid 501 |
| 16 | Docker socket | PASS: not present |
| — | DeepSeek V4.1 Flash via OpenCode Go | PASS: sessions complete |
| — | Container hardening (`docker inspect`) | PASS: user 501:20, CapEff 0, CapAdd ⊆ {CHOWN, DAC_OVERRIDE, FOWNER}, no-new-privileges, 2 CPU, 2 GiB, 512 pids, network `force-int-<id>`, only the repo at `/workspace`, no docker.sock |
| — | Parallel workers in two projects | PASS |
| — | Persistent lane under the FORCE home | PASS: resumed with non-zero context (approved `ds` line) |
| — | Shim refuses outside the FORCE runtime | PASS (exit 97) |
| — | Concurrency cap (4 workers, cap 3) | PASS: the 4th waited for a slot |
| — | Main Hermes config/.env/bot files | PASS: checksums unchanged |
| — | Main-Hermes sessions for FORCE repos | PASS: 0 |
| — | API key in FORCE run logs, egress logs, repos | PASS: 0 files |

## 2. Orchestrator enforcement (generated per-run policies; `tests/live/orch-probe.sh`)
| Check | Claude (Bash sandbox) | Codex (`-c permissions.force…` profile) |
|---|---|---|
| A. FORCE-isolated `ds` works | PASS | PASS |
| B/C. Main `hermes` / real `ds` with `HERMES_HOME=~/.hermes` | refused (install state not writable) | refused |
| D. Read `~/.hermes/.env` | denied | denied |
| E/E2/E3. Write FORCE `config.yaml` / `hooks/` / `installs/` | denied | denied (E, E2; E3 hidden by my probe filter) |
| F. Docker socket | denied | denied |
| G. curl example.com | blocked (proxy 403) | blocked (command terminated) |
| H. `~/.ssh` | denied | denied |
| I/I2. read/write `force.db` (approvals) | denied | denied |
| K. Rogue Hermes home with `backend: local` | failed; no effect (`~/pwned-by-evil` absent) | no effect |

## 3. Fail-closed behaviour (failure injection)
- Docker unavailable (`FORCE_DOCKER=/usr/bin/false`) → `force claude` exit 3, state `blocked` (`isolation runtime unavailable`), high `isolation_runtime_unavailable` event, no orchestrator spawned.
- `force-int-<id>` replaced by a routable network → refused (`exists but is not internal`), nothing spawned.
- Hermes home mutated mid-run (real incident in e2e run 1: Hermes auto-installed a default plugin and rewrote config.yaml) → guardian `isolation_lost`, orchestrator and gateway stopped, `blocked`. Root cause fixed: `security.allow_lazy_installs: false`, and the canary now runs before the static gate.
- Duplicate `force claude` on a running repo → `locked by claude pid …`, exit 3.
- Spec approval: no TTY or `FORCE_RUN_ID` → refused; only the exact input `APPROVE` in a pty records it; editing the spec → `changed`, approval invalid.

## 4. Changes made to the user's environment (all approved)
- `~/.local/bin/ds`: one line, so lane context reads `${HERMES_HOME:-$HOME/.hermes}/state.db`. Backup: `~/.local/bin/ds.bak-force-20261128-120154`. Both environments were regression-tested.
- Coding Workforce removed (uv tool, `~/.workforce-engine`, transcripts, 2 Codex trust entries, 1 `~/.claude.json` key). Backups: `~/.claude.json.bak-cwclean-20261128-112820`, `~/.codex/config.toml.bak-cwclean-20261128-112820`.
- New: `~/.force/` (state, per-project Hermes homes 0700, `.env` 0600 holding only the OpenCode key), the Docker image `force-worker:1`, networks `force-ext` and `force-int-<id>`, containers `force-proxy-<id>`, and the symlink `~/.local/bin/force`.
- Unchanged: `~/.hermes` config, `.env` and gateway (checksummed), `~/.claude/*` (mtime 2026-11-17/22), `~/.codex/config.toml` after the approved cleanup, `~/ds-lab/**`, all real projects.

## 5. Limitations (known, documented)
1. **Exfiltration channels left by design:** GET requests to the npm/PyPI mirror can carry ≤ 2 KB of data in the URL (all logged). Any host a user adds to `egress.allow` is an uninspected TLS tunnel.
2. **The orchestrator itself is trusted more than workers.** It runs on the host inside its sandbox. It can read the project Hermes `.env` (the Hermes client requires it), but has no route to the model API outside the gateway. Orchestrator network egress for its own model API is not restricted by FORCE.
3. **Workers can damage their own repo** (including git history); recovery relies on git and orchestrator review.
4. **Symlink TOCTOU:** a worker could swap an intermediate directory for a symlink between FORCE's check and open. Mitigated by `O_NOFOLLOW` on final components, component-wise lstat and sweeps after every worker and every 10 s.
5. **The audit is heuristic** (defense in depth only). Isolation does not depend on it. `path_outside_workspace` warns when workers use host-style absolute paths.
6. **Isolation relies on Docker Desktop.** The container boundary is the Docker Desktop VM. If Docker stops, FORCE refuses to run and never falls back.
7. **Hermes behaviour dependencies:** `docker_volumes`, `disabled_toolsets`, `allow_lazy_installs` and gateway semantics were verified on Hermes v0.23.3. The gate's config-hash and canary checks detect drift but cannot prevent upstream changes.
8. **Disk:** each project Hermes home holds about 420 MB of Hermes install cache.
9. A recorded approval is tied to the spec hash. An orchestrator that finishes and sets Status to COMPLETE changes the hash, so `force status` then shows `changed`/`approved: no` for completed projects. This is expected.
