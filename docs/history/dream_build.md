# dream_build.md — FORCE

> **Historical design document.** It describes an earlier Docker-isolated architecture that FORCE no longer uses. For current behaviour see [README.md](../../README.md) and [docs/architecture.md](../architecture.md).

> The authoritative spec. The orchestrator builds exactly what is here, no more.
> Sections marked 🔒 need human approval before the build starts, and again for any deviation.

**Status:** COMPLETE (internal implementation doc, rev 5; verified 2026-11-28, see docs/e2e-report.md). Rev 4 (final architecture: dedicated Docker-isolated Hermes runtime, approved 2026-11-28). Scope approved by the user's directive in chat on 2026-11-28; no further approval cycle for FORCE itself. Projects initialized *by* FORCE still require approval (FR-1a).
**Repo:** `/Users/dev/force` (approved location).

**Decisions recorded (rev 2, 2026-11-28):** D-1 both orchestrators run headless by default, with structured events, session ids, logs and exit codes captured; existing sandbox and permission boundaries kept. D-2 repo at `~/force`. D-3 dashboard on 127.0.0.1:4777, conflict detection, no duplicate instances. D-4 repository-agnostic: no project paths hardcoded anywhere; repos are discovered only via `force init`. D-5 EXTERNAL's `.workforce.yaml` is left untouched. D-6 clean implementation, with no compatibility with the removed Coding Workforce CLI.

## 1. Vision
FORCE is a global CLI and a loopback-only dashboard that **wraps** the validated
`dream_build.md → orchestrator → ds → DeepSeek worker` workflow (`~/ds-lab/WORKFLOW.md`).
It registers a repo, checks its spec is approved and unchanged, launches Claude Code or
Codex with the autonomous-implementation prompt, and shows what every orchestrator,
worker, lane, test and quota window is doing. It does not replace `ds`, Hermes,
`WORKFLOW.md`, the brief format, or the verification rules. One user, one machine.

## 2. Objectives
- O-1 From a fresh repo with an approved `dream_build.md`: `force init` → `force claude` (or `force codex`) → verified completion, with no manual steps beyond approval.
- O-2 Dashboard shows every page in §3.4 from real sources (§11), refreshed live (≤ 5 s latency).
- O-3 Two projects can run at the same time; one repo can never have two orchestrators.
- O-4 An interrupted run is detected and resumable with the same command.
- O-5 Zero changes to global `~/.claude/CLAUDE.md`, `~/.codex/AGENTS.md`, `~/.codex/config.toml`, Hermes config/profiles, or providers.

## 3. Functional requirements

### 3.1 Commands (exactly these; anything else → `Unknown command: <x>. Run 'force help'.`, exit 2)
| ID | Command | Behaviour |
|---|---|---|
| FR-1 | `force init` | In the git repo containing cwd (not a git repo → `Not a git repository.`, exit 2). Refuses protected paths (§8.6). Safe scan (FR-9). Reads `dream_build.md` at the repo root in full. If it is missing, it registers state `initialized` and prints `No dream_build.md found. Write one from ~/ds-lab/templates/dream_build.md, then run force init again.` It records the file's SHA-256 and parses `**Status:**`, then applies the approval rule (FR-1a). It ensures `docs/review/{briefs,runs}/`, `docs/review/runs/run-ds.sh` (absolute repo path baked in, exactly the WORKFLOW.md script) and `PROGRESS.md` exist without overwriting them. Idempotent: running it again with nothing changed prints `Already initialized: <name> (<state>)` and changes no files (mtimes unchanged). |
| FR-1a | Spec approval (inside `force init`, no new command) | Approval is explicit and recorded, never automatic. The human (1) sets `**Status:** APPROVED (by <name>, <date>)` in `dream_build.md`, then (2) runs `force init` in a real terminal. When the Status says APPROVED and no approval is recorded for the current hash, `force init` prints the spec path, hash (first 12 hex), section count and the Status line, then asks `Approve dream_build.md <hash12> for autonomous build? Type APPROVE to confirm:`. Only the exact input `APPROVE` records `approvals(project_id, spec_hash, approved_by=$USER, approved_at)` and moves the state to `ready`. Anything else → `Not approved.`, state stays `awaiting_approval`, exit 0. Approval is **refused** (state `awaiting_approval`, message `Approval needs an interactive terminal.`) when stdin or stdout is not a TTY, or when `FORCE_RUN_ID` is set (every orchestrator FORCE launches has it set), so neither an orchestrator nor a worker can approve. A Status without APPROVED never prompts. Editing the spec after approval changes the hash and invalidates the approval (FR-10). |
| FR-2 | `force claude.md` | Writes/updates a FORCE-managed block in `<repo>/CLAUDE.md` between `<!-- FORCE:BEGIN v1 -->` and `<!-- FORCE:END -->`. Content is generated from the repo: name, absolute path, test command (detected or from spec §15), run-ds.sh path, spec path + hash, phase list from §12, pointers to `~/ds-lab/WORKFLOW.md` rules (inlined summary, not a link only). Content outside the markers is preserved byte-for-byte. Before any change, copies the old file to `~/.force/backups/<project-id>/CLAUDE.md.<UTC timestamp>`. No change needed → `CLAUDE.md is up to date.` and no backup. |
| FR-3 | `force agents.md` | Same as FR-2 for `<repo>/AGENTS.md` (Codex wording). |
| FR-4 | `force claude` | Preflight (FR-10) plus the isolation gate (§8.2), then a headless launch in the repo (the only mode): `claude -p --model claude-opus-5-5 --effort low --output-format stream-json --verbose --session-id <uuid> --permission-mode acceptEdits --settings <run>/claude-settings.json --append-system-prompt-file <run>/prompt.md`, with the task on stdin. The per-run settings file holds the generated sandbox policy (§8.3) and is never written to user, global or repo settings. Env: `HERMES_HOME=<project hermes home>`, `DS_TOOLSETS=terminal,file,todo`, `FORCE_RUN_ID`, `FORCE_PROJECT_ID`, PATH prefixed with `~/.force/bin`. Stream-json is written redacted to `<run>/events.jsonl` with a one-line summary per event on the terminal, and the session id goes to `runs.session_id`. |
| FR-5 | `force codex` | Same preflight and isolation gate, then `codex exec -p dslab -C <repo> --skip-git-repo-check --json -o <run>/last.md -c default_permissions="force" -c features.network_proxy=true -c permissions.force.*=<generated policy §8.3> -`, with the prompt on stdin and the same env as FR-4. No `-s/--sandbox` flag, since it would override the permission profile. Nothing is written under `~/.codex`. JSONL goes to `<run>/events.jsonl` (redacted), and the thread id goes to `runs.session_id`. |
| FR-4a | Both | No interactive mode. Ctrl-C/SIGTERM to `force` is forwarded to the child. Redacted stdout/stderr also go to `~/.force/runs/<run-id>/{stdout,stderr}.log`. `force claude`/`force codex` stay attached until the child exits and print the final state. |
| FR-6 | `force status` | Without args, in a registered repo: one block (name, path, state, spec hash ok/changed, lock holder, current phase from PROGRESS.md, last run). Outside a repo: one line per registered project. `--json` gives the same as JSON. Read-only. |
| FR-7 | `force dashboard` | Serves the dashboard on `127.0.0.1:4777` (`--port N` allowed; the host is fixed at 127.0.0.1). Single instance: `~/.force/dashboard.pid` holds `{pid, port, started_at}`. If that pid is alive and `GET /api/health` on its port returns `{"app":"force"}`, no second server starts. A stale pid file is removed. If the port is held by anything else → `Port <n> in use by another process.`, exit 1, nothing opened. In both the new and the already-running case it **opens `http://127.0.0.1:<port>` in the default browser** with `open <url>` (macOS; fixed argv, URL built only from the port number), prints `FORCE dashboard: http://127.0.0.1:<port>`, and exits 0 when already running; a new server keeps running in the foreground. `FORCE_NO_OPEN=1` suppresses the browser (tests only). |
| FR-8 | `force help`, `force --help`, `force version`, `force --version` | Help lists exactly the 7 commands; version prints `force <semver>`. |

### 3.2 Behaviours
| ID | Requirement |
|---|---|
| FR-9 | Safe scan: walks the repo via `git ls-files -co --exclude-standard` (so ignored files are skipped), additionally excludes `.git/`, `node_modules/`, `.venv/`, `venv/`, `vendor/`, `dist/`, `build/`, `.next/`, `__pycache__/`, and secret patterns (`.env*`, `*.pem`, `*.key`, `*.p12`, `id_rsa*`, `*credentials*`, `*secret*`, `.npmrc`, `.netrc`). Never reads excluded file contents. Records only counts by extension, detected stack (package.json / pyproject / go.mod / Cargo.toml), test command, total size. Max 20k files; beyond that records `truncated`. |
| FR-10 | Preflight for `force claude`/`force codex`. Each failure has its own message and exits 3: not registered (`Run force init first.`); no spec; no recorded approval for the current hash (`dream_build.md is not approved. Set Status to APPROVED and run force init in a terminal.`); spec hash differs from the approved hash (`dream_build.md changed since approval (hash <old8> → <new8>). Re-approve with force init.`); repo lock held by a live process (`<repo> is locked by <claude|codex> pid <n> since <time>.`); active workers found by reconciliation (FR-12) (`Workers still running for <repo>: <n>. Wait or stop them first.`); binary missing (`claude`/`codex`/`hermes`/`ds` not on PATH). If an OpenCode Go quota window is ≥ 95 % used, it prints a warning and continues. A stale lock (pid dead) is cleared with a notice. |
| FR-11 | Run state machine (§9.2). Launch → `running`. Orchestrator exits 0 and `PROGRESS.md` / spec Status says COMPLETE → `verifying` while FORCE re-runs the spec's test command once, then `completed` (pass) or `failed`. Exit 0 without COMPLETE → `interrupted`. Non-zero exit → `failed`. SIGINT/SIGTERM to FORCE → forwards to child, marks `interrupted`. A `BLOCKED:` line in PROGRESS.md (written by the orchestrator per WORKFLOW.md) → `blocked` with the reason. |
| FR-12 | Recovery = reconciliation, not session resumption alone. Before every launch on a project that has run before, `reconcile(project)` builds a recovery report from persisted facts: (a) spec hash vs approved hash; (b) git: HEAD, branch, dirty/untracked files, and commits since the last run start, mapped to phases by commit subject `P<n> …`; (c) `PROGRESS.md` phase table: DONE/BLOCKED rows; (d) AC verification: AC ids with PROGRESS.md evidence vs spec §14; (e) active workers: `docs/review/runs/*.out` without an `EXIT=` line, lane `.lock` dirs for this repo, and Hermes sessions with this repo as `cwd`/`git_repo_root` and `ended_at IS NULL` that are younger than 6 h; (f) the last FORCE run's end state, exit code and session id. The report is stored in `recoveries` and rendered into the resume prompt (§3.3). Rules: active workers → refuse (FR-10); dirty tree → the prompt tells the orchestrator to review the diff before anything else, and nothing gets committed unreviewed; phases DONE in PROGRESS.md *and* with a matching commit are treated as done, any mismatch is listed for re-verification. Then FORCE resumes the previous session (`claude -p --resume <id>` / `codex exec resume <id> -`) only if the same orchestrator ran last, the session id is known and the hash is unchanged. Otherwise it starts a fresh session. Either way the reconciled report, not the conversation, is the source of truth. A new run is recorded, linked to the previous one. `completed` → `Project is completed. Nothing to do.`, exit 0. |
| FR-13 | Multi-project: registry holds any number of projects; locks are per repo; dashboard lists all. |
| FR-14 | Registry is central at `~/.force/force.db`; projects are identified by a stable id (first 12 hex of SHA-256 of the realpath). Moving a repo → it shows as `missing` in status/dashboard; `force init` at the new path registers it anew. |

### 3.3 Injected prompt (files under `src/prompts/`, versioned)
- **start:** "You are the orchestrator for `<repo>`. Follow `~/ds-lab/WORKFLOW.md` exactly. `dream_build.md` (hash `<h>`) is APPROVED. Determine state from PROGRESS.md and git log, then build every remaining phase autonomously by delegating to `ds` via `docs/review/runs/run-ds.sh` with absolute paths, verify independently, commit locally per phase, append PROGRESS.md. Do not ask the human except for architecture/security deviations or real blockers; on a blocker write `BLOCKED: <reason>` to PROGRESS.md and stop. Finish only when every AC is verified by command, then set spec Status to COMPLETE." Plus the project facts from FR-2.
- **resume:** same, prefixed with "Resuming after <state> (previous run <id>, exit <n>). Check working tree first; nothing uncommitted from a worker may be committed without review."

### 3.4 Dashboard pages (read-only, observational, no command execution from the browser)
| ID | Page | Content |
|---|---|---|
| FR-20 | Overview | Counts by state, running orchestrators, active workers, quota windows, latest errors, health summary. |
| FR-21 | Projects | Table + per-project page: state, spec hash/status, phases & PROGRESS.md table, runs. |
| FR-22 | Orchestrators | Each run: claude/codex, model, effort, pid, start/end, exit, state transitions; Codex JSONL events; Claude run shows its transcript file if present under `~/.claude/projects/<slug>/` (read-only). |
| FR-23 | DeepSeek workers | Hermes sessions with `cwd` inside a registered repo: model, provider, fallback_active, tokens (in/out/cache/reasoning), api calls, tool calls, duration; timeline (Gantt-like) per project; brief ↔ out file ↔ session link via run-ds out files. |
| FR-24 | Lanes | `~/.local/state/ds/lanes/*.env`: lane, repo, session, tasks n/4, idle time, failed flag, context tokens, lock present. |
| FR-25 | Task history | Briefs (`docs/review/briefs/*.md`) with their out file, `EXIT=` code, duration, worker session. |
| FR-26 | Live logs | SSE tail of the run's events, `~/.hermes/logs/agent.log` and `errors.log` filtered to the project's sessions, all passed through redaction (§8.3). |
| FR-27 | Git activity | `git log` (last 50), current branch, dirty files count, per-phase commits. |
| FR-28 | Tests / verification | Test command, last FORCE verification result, AC table from spec with "verified by" column and PROGRESS.md evidence. |
| FR-29 | Subscription usage | `hermes usage --provider opencode-go --json` windows (rolling/weekly/monthly %, reset times), polled every 60 s and cached; tokens per day from state.db shown separately and labelled "tokens are not quota". |
| FR-30 | Approvals / blockers | Projects in `awaiting_approval` or `blocked`, with spec status line and the BLOCKED reason. Display only: approving is done by editing the spec. |
| FR-32 | Security | `security_events` (time, project, run, session, severity, kind, detail), proxy allow/deny log tail per project, isolation-gate results per run, guardian failures, symlink sweeps. Read-only. |
| FR-31 | System health | Binaries + versions (claude, codex, hermes, ds, node, git, sqlite), `~/.hermes/.env` presence (never contents), Hermes state.db readable, stale locks, FORCE db size, last collector errors. |

## 4. Non-functional requirements
| ID | Requirement |
|---|---|
| NFR-1 | macOS (Darwin), Node ≥ 22.5 (machine has 24.20), pnpm. |
| NFR-2 | `force status` < 500 ms with 20 projects. Dashboard page load < 1.5 s locally. |
| NFR-3 | Collectors never write to `~/.hermes`, `~/.local/state/ds`, `~/.claude`, `~/.codex`; Hermes db opened `?mode=ro` with busy timeout 2 s and tolerated if locked. |
| NFR-4 | Dashboard survives a missing/unreadable source: shows "unavailable: <reason>" on that panel only. |
| NFR-5 | All FORCE state under `~/.force/` (override `FORCE_HOME` for tests). |
| NFR-6 | Installed globally with `pnpm link --global` (or a `~/.local/bin/force` symlink); uninstall = remove link + `~/.force`. |

## 5. Technology stack 🔒
- **CLI, API server, core:** TypeScript run directly by Node (type stripping; Node ≥ 22.18 in the worker image, 24.x on the host), erasable syntax only. **Zero runtime dependencies**: `node:sqlite`, `node:http`, `node:util.parseArgs`, `node:child_process`, `node:test`.
- **Dashboard UI:** Next.js 15 static export (`output: "export"`) + Tailwind 4 + shadcn/ui components (copied into the repo) + SSE consumption. Its dependencies live only in `dashboard/package.json`, built once with `pnpm build` and served by the FORCE API server.
- **Tests:** `node --test` (unit, integration, CLI and HTTP), plus live e2e scripts. No Playwright (it would need a browser download); dashboard tests use HTTP and HTML assertions.
- **Worker runtime:** Docker Desktop, image `force-worker:1` (node:22-bookworm + python3-venv, python3-pip, pnpm 9.15.9, ripgrep, jq, user worker 501:20 with HOME /opt/worker; `runtime/image/Dockerfile`), egress proxy `runtime/proxy/egress-proxy.js` (zero deps).

## 6. System architecture 🔒
```
force claude|codex (host, trusted)
  ├─ preflight + isolation gate (§8.2) ──────────────── fail → exit 3, nothing launched
  ├─ ensure project runtime:  ~/.force/hermes/projects/<id>/   (HERMES_HOME; config generated, 0600)
  │     docker network force-int-<id> (--internal) + force-ext; container force-proxy-<id> (alias force-proxy)
  ├─ start project gateway:  HERMES_HOME=<ph> hermes gateway run -q   (outside any sandbox; owns Docker access)
  ├─ guardian loop (10 s): re-verify isolation, sweep escaping symlinks, audit → on failure kill gateway, state blocked
  └─ spawn orchestrator in its sandbox (§8.3):  Claude Bash sandbox | Codex permission profile
        └─ run-ds.sh → ~/.force/bin/ds (shim: slot semaphore, env pinning, post-run symlink sweep) → ds (unchanged except
           the approved lane-db line) → hermes chat (client) ──unix socket──> project gateway
              └─ gateway runs the agent on the host (holds the API key) and calls opencode.ai
                 └─ worker tools run ONLY in docker: force-worker:1, --user 501:20, no caps, no-new-privileges,
                    2 CPU / 2 GiB / 512 pids, repo mounted at /workspace, network force-int-<id> only
                       └─ egress: force-proxy-<id>:8080 read-only npm/PyPI mirror; :3128 CONNECT denied unless project allowlist
force dashboard → node:http on 127.0.0.1:4777 → static UI (dashboard/out) + GET JSON/SSE API → core collectors (read-only)
```

## 7. Component responsibilities 🔒
| Component | File(s) | Responsibility |
|---|---|---|
| CLI entry | `bin/force`, `src/cli/index.ts` | dispatch of the 7 commands + help/version, exit codes |
| init/approval | `src/cli/init.ts` | scan, spec hash, register, scaffold, TTY approval (FR-1a) |
| managed docs | `src/cli/manageddocs.ts` | CLAUDE.md/AGENTS.md blocks, backups |
| launch | `src/cli/launch.ts` | preflight, lock, runtime ensure, gateway, guardian, spawn, state machine, verification, recovery |
| status | `src/cli/status.ts` | text/JSON |
| dashboard | `src/cli/dashboard.ts`, `src/server/*.ts` | single instance, browser open, HTTP API + SSE + static files |
| registry | `src/core/registry.ts` | force.db schema/migrations/queries |
| spec / scan / lock / redact / safefs | `src/core/*.ts` | parsing, safe scan, locks, redaction, **canonical-path + no-follow file access** |
| runtime | `src/core/runtime/*.ts` | Hermes project home generation, docker networks/proxy/image checks, gateway mgmt, sandbox policy generation, isolation gate |
| audit | `src/core/audit.ts` | post-execution audit of worker sessions, proxy log, symlinks, main-Hermes bypass → `security_events` |
| collectors | `src/core/collectors/*.ts` | hermes (project homes + main, read-only), lanes, logs, git, usage, progress |
| shim | `runtime/bin/ds` | installed to `~/.force/bin/ds` |
| proxy / image | `runtime/proxy`, `runtime/image` | egress + worker image |
| UI | `dashboard/` | 13 pages (12 + Security) |

## 8. Security architecture 🔒
Full rationale and experiments: `docs/worker-isolation.md`.
1. **Dashboard:** binds 127.0.0.1 only; Host-header allowlist (`127.0.0.1:<port>`, `localhost:<port>`) else 403; GET/HEAD only else 405; no CORS; responses redacted; it never runs commands except the fixed-argv reads in §8.9.
2. **Isolation gate (before any worker can start; fail-closed, no fallback).** `force claude/codex` refuse to launch (exit 3, `Isolation check failed: <check>`) unless all of these hold: Docker daemon reachable; image `force-worker:1` exists with label `org.force.role=worker`; network `force-int-<id>` exists with `Internal=true`; container `force-proxy-<id>` is running, read-only, cap-drop ALL, attached to both networks, its ALLOW_CONNECT equals the project allowlist; the project Hermes home `config.yaml` is byte-identical to FORCE's generated content (hash stored in force.db) with backend docker, `docker_run_as_host_user: true`, a fixed `docker_volumes` repo mount, `docker_mount_cwd_to_workspace: false` and `disabled_toolsets`; `.env` is mode 0600 and contains only `OPENCODE_GO_API_KEY`; no `hooks/`, `plugins/` or `skills/` content other than what FORCE created; the gateway FORCE started is alive and its `gateway_state.json` names this home; the orchestrator sandbox policy file was generated. A **live canary** worker task (`ds` with a fixed probe) must show /workspace = repo, uid 501, CapEff 0, NoNewPrivs 1, no host /Users, and denied egress. The guardian re-checks the static items every 10 s during the run. Any failure kills the project gateway (in-flight workers die and new ones cannot start, because the sandboxed client cannot start a gateway with Docker access) and marks the project `blocked` with a security event.
3. **Orchestrator sandbox (generated per run).** Claude: `sandbox.enabled`, `allowUnsandboxedCommands:false`, `autoAllowBashIfSandboxed:true`; writes allowed: repo, `<run>/shim`, `~/.local/state/ds`, `~/.force/slots`, and in the project Hermes home only `logs/`, `spawn-ledger.json[.lock]`, install lock/lease paths; deny-read: main `~/.hermes` secrets/state (`.env, auth.json, config.yaml, state.db*, sessions, platforms, memories, pairing, gateway*, runtime, logs`), `~/.ssh`, `~/.aws`, `~/.config/gh`, `~/.docker`, `~/.netrc`, `~/.npmrc`, `~/.gitconfig`, `~/.claude.json`, `~/.codex`, `~/.force/force.db`, every *other* registered project's repo and Hermes home; network domains `localhost`, `127.0.0.1` (gateway WebSocket) plus the project's orchestrator allowlist (default: none); Unix sockets: only `<ph>/gateway.sock`; `allowLocalBinding:true`. Permission deny rules for `Bash(git push:*)`, `Bash(sudo:*)`, `Read(~/.ssh/**)`, `Read(~/.hermes/.env)`, `Read(~/.aws/**)`. Codex: the same policy as a `-c permissions.force…` profile (`:root` read, the writable set above = write, the deny set = deny, `network.domains`, `network.unix_sockets`, `features.network_proxy=true`). Verified effects: main `hermes`/`ds` fail (install state not writable; config/.env unreadable), the Docker socket is unreachable, the FORCE config is read-only, and arbitrary hosts are blocked.
4. **Worker container:** (project homes also set `security.allow_lazy_installs: false`; orchestrators get a per-run GIT_CONFIG_GLOBAL with only user.name/email.) repo-only mount, `--user 501:20`, effective caps 0, `no-new-privileges`, `--pids-limit 512`, `--cpus 2`, `--memory 2048m` (configurable in `~/.force/config.json`: `worker.cpus`, `worker.memoryMb`, `worker.pids`, `worker.maxConcurrent`), default Docker seccomp/AppArmor profile, no Docker socket, no host env (only proxy/registry vars), toolsets limited by the gateway (`disabled_toolsets`; web/browser/code_execution refused at `session.create`). **Global concurrency:** at most `worker.maxConcurrent` (default 3) worker containers across all projects, via slot locks in `~/.force/slots` (shim) and a guardian count check; the Docker Desktop VM (15 CPU / 7.7 GiB here) caps the total regardless.
5. **Egress / data-loss prevention:** per-project internal network + proxy. Default: only the read-only mirror (GET/HEAD, empty bodies, no Authorization/Cookie headers forwarded, URL ≤ 2048, fixed upstreams registry.npmjs.org, pypi.org, files.pythonhosted.org; metadata links rewritten to the mirror; off-mirror redirects refused). No CONNECT, so no TLS tunnel, no git push/clone over HTTPS, no uploads. Optional per-project CONNECT allowlist in `~/.force/projects/<id>/egress.allow` (host:443 only, user-edited, outside every sandbox); CONNECT traffic cannot be inspected, so allowlisted hosts are documented as an exfiltration channel. Remaining unavoidable channel: data encoded into GET URLs to the mirror (≤ 2 KB per request, all logged). All proxy decisions go to `~/.force/logs/egress/<id>.jsonl`.
6. **Credentials:** the OpenCode key exists only in the main `~/.hermes/.env` and per-project `<ph>/.env` (0600). It is never mounted into containers, never in docker env, never in run logs (redaction set built from both files), never in API responses. The orchestrator client can read `<ph>/.env` (the Hermes client checks it); without network access to opencode.ai from inside the sandbox, that does not enable unconfined workers. A worker can see none of it.
7. **Symlinks and paths (host side):** all FORCE file access to repos goes through `safefs`: `realpath` of the repo root, every path resolved and required to stay inside the root, `O_NOFOLLOW` opens, `lstat` checks, size caps. The scanner and collectors never follow symlinks. After every worker exit (shim) and every guardian tick, FORCE lists symlinks in the repo; any whose target resolves outside the repo (or is absolute) is removed and recorded as a `symlink_escape` security event (the target is never read). `git` commands from FORCE run with `core.symlinks=false` where reading content.
8. **Approvals:** recorded only by `force init` with a TTY, `FORCE_RUN_ID` unset and the exact input `APPROVE`. `force.db` is deny-read/write in both orchestrator sandboxes and not present in containers.
9. **Fixed subprocess allowlist (never shell, never user input except registered ids/paths):** `git -C <repo> …` (read commands), `docker` (inspect/network/run proxy/ps/logs), `hermes usage --provider opencode-go --json`, `hermes gateway run -q` with HERMES_HOME, `claude`/`codex` launch argv, `open <url>`, `<bin> --version`.
10. **Post-execution audit (defense in depth):** per worker session in the project state.db: terminal commands matching network/exfil/destructive patterns, file paths outside /workspace, refused toolsets; proxy denies in the run window; symlink escapes; any *main* `~/.hermes/state.db` session whose cwd is inside the repo during the run (bypass attempt) → `security_events` (severity, kind, detail, run, session) shown on the Security page. High severity → project `blocked`.
11. **Untrusted input:** spec/repo/worker text is data, quoted into prompts, never interpreted by FORCE.

## 9. Database design 🔒
### 9.1 Tables (`~/.force/force.db`, WAL, `user_version` migrations)
- `projects(id TEXT PK, name, path UNIQUE NOT NULL, state NOT NULL CHECK(state IN (…§9.2)), spec_hash, spec_status, scan_json, created_at, updated_at)`
- `runs(id TEXT PK, project_id FK NOT NULL, orchestrator CHECK IN('claude','codex'), session_id, resumed_session INTEGER, events_path, model, effort, pid, prompt_kind CHECK IN('start','resume'), prev_run_id, recovery_id, started_at, ended_at, exit_code, end_state)` index `(project_id, started_at)`
- `approvals(id INTEGER PK, project_id FK NOT NULL, spec_hash NOT NULL, approved_by NOT NULL, approved_at NOT NULL, UNIQUE(project_id, spec_hash))`
- `recoveries(id INTEGER PK, project_id FK, report_json NOT NULL, at)`
- `security_events(id INTEGER PK, project_id, run_id, session_id, severity CHECK IN('info','warn','high'), kind NOT NULL, detail NOT NULL, at NOT NULL)` index `(project_id, at)`
- `runtimes(project_id PK, hermes_home NOT NULL, config_hash NOT NULL, network NOT NULL, proxy NOT NULL, egress_allow TEXT NOT NULL DEFAULT '', updated_at)`
- `gate_results(id INTEGER PK, run_id, check_name, ok INTEGER, detail, at)`
- `locks(project_id PK FK, run_id, pid, orchestrator, acquired_at)`
- `transitions(id INTEGER PK, project_id, from_state, to_state, reason, at)`
- `verifications(id, project_id, run_id, command, exit_code, passed, summary, at)`
- `backups(id, project_id, file, backup_path, at)`
- `collector_errors(source, message, at)` (capped 500 rows)

### 9.2 States
`initialized → awaiting_approval → ready → running → verifying → completed`; from `running`: `blocked | interrupted | failed`; those three → `running` on resume; any → `awaiting_approval` when spec hash changes or Status leaves APPROVED (detected at init/status/preflight). `missing` is a display-only flag, not a state.

## 10. API specification
### CLI exit codes
0 ok · 1 runtime error · 2 usage error · 3 preflight refused · 130 interrupted.
### Dashboard HTTP (GET only, JSON unless noted)
`/api/projects`, `/api/projects/:id`, `/api/runs/:id`, `/api/workers?project=`, `/api/lanes`, `/api/tasks?project=`, `/api/git/:id`, `/api/tests/:id`, `/api/usage`, `/api/health`, `/api/stream/:runId` and `/api/stream/logs?project=` (SSE, `text/event-stream`, heartbeat 15 s).

## 11. Integration requirements (all verified present on this machine, 2026-11-28)
| Source | What is read | Notes |
|---|---|---|
| `~/.hermes/state.db` | `sessions` (id, model, billing_provider, cwd, git_repo_root, tokens, api_call_count, tool_call_count, started_at, ended_at, end_reason), `session_model_usage`, `messages` (count only) | read-only; session↔project by `cwd`/`git_repo_root` |
| `~/.hermes/logs/agent.log`, `errors.log` | tail | filtered + redacted |
| `~/.local/state/ds/lanes/<key>.env` + `.lock` dirs | SESSION/TASKS/LAST/FAILED/ROOT | parsed as key=value, never sourced |
| `hermes usage --provider opencode-go --json` | windows[] | Hermes v0.23.3 |
| Codex `--json` JSONL, `-o last.md` | events | codex-cli 0.171.0 |
| Claude Code transcripts `~/.claude/projects/<slug>/*.jsonl` | read-only | Claude Code 2.1.330 |
| repo `PROGRESS.md`, `docs/review/{briefs,runs}` | tables, `EXIT=` lines | |
| git | fixed argv | 2.50.1 |
Not used: `hermes insights` (aggregates duplicate state.db), `--usage-file` (needs changing `ds`; out of scope).

## 12. Development phases
| Phase | Goal | Exit criteria |
|---|---|---|
| P1 | Inspection, spec, isolation research | done |
| P2 | Scaffold: package.json, bin/force, help/version/unknown, node:test harness | CLI tests green |
| P3 | Core: registry, spec parser/hash, safefs, scan, redaction, lock | unit tests incl. symlink, secret exclusion, redaction corpus |
| P4 | `force init` (+ approval) and `force status` | idempotency, TTY approval tests |
| P5 | `force claude.md` / `force agents.md` | preservation/backup tests |
| P6 | Runtime: project Hermes home, docker networks/proxy, gateway mgmt, sandbox policy gen, isolation gate, shim | gate unit tests with fake docker; live gate check |
| P7 | Launch: preflight, lock, spawn, guardian, state machine, recovery, verification, audit | stub-orchestrator tests |
| P8 | Collectors + HTTP API + SSE + dashboard command | HTTP security tests |
| P9 | Dashboard UI (13 pages), static export | HTML/JS smoke tests against fixture API |
| P10 | Global install, e2e in disposable repos (Claude + Codex), security re-run | §14 all green |

## 13. Task dependencies
P2 → P3 → {P4, P7} (parallel, disjoint `src/cli/*` vs `src/core/collectors/*`) → P5 (after P4) → P6 → P8 → P9 → P10. Within P9 pages can be split by file across 2 workers.

## 14. Acceptance criteria
| ID | Given / When / Then | Verified by |
|---|---|---|
| AC-1 | Fresh git repo with DRAFT spec → `force init` → state `awaiting_approval`, hash recorded; run again → `Already initialized`, no file mtimes change | e2e `init.idempotent` |
| AC-2 | Repo containing `.env`, `secrets/x.key`, gitignored `big/` → scan records none of their contents or names | `scan.excludes` |
| AC-3 | CLAUDE.md with user text above/below → `force claude.md` twice → user text byte-identical, one backup, second run reports up to date | `manageddocs.preserve` |
| AC-4 | Spec edited after approval → `force claude` exits 3 with hash message, no process spawned | `preflight.hash` |
| AC-5 | Run holding the lock → second `force codex` in same repo exits 3 naming the holder; a different repo launches fine | `lock.concurrent` |
| AC-6 | Orchestrator killed mid-run with a dirty tree and one PROGRESS.md phase DONE → state `interrupted`. The next `force claude` stores a recovery report (hash ok, dirty files listed, phase P1 done and matched to a commit), puts it into the resume prompt, and resumes the same session id. A changed orchestrator or a hash mismatch → fresh session. A run-ds `.out` without `EXIT=` → refused with `Workers still running` | `launch.recover` (stub binaries record argv/stdin) |
| AC-6a | Headless run → `events.jsonl` exists, is redacted, `runs.session_id` and `exit_code` are set, Orchestrators page shows the events live | `launch.headless` + Playwright |
| AC-6b | Stub `claude` emits a permission-denied event and exits without COMPLETE → state `blocked`, reason names the tool; argv never contains `bypassPermissions`/`dangerously` | `launch.denied`, `launch.argv-guard` |
| AC-7a | Already running → second `force dashboard` calls `open http://127.0.0.1:4777` and exits 0, still one server; a fresh start also calls `open`; a non-FORCE listener on the port → exit 1, `open` not called | `dashboard.single-instance` (stub `open` on PATH) |
| AC-1a | Status APPROVED, no TTY (or `FORCE_RUN_ID` set) → `force init` records no approval and `force claude` exits 3 `not approved`; with a pty and input `APPROVE` → approval row for the hash, state `ready`; input `yes` → not approved | `approval.tty` (node-pty-free: `script -q` pty wrapper) |
| AC-14 | Security re-run against the production runtime, under both `force claude` and `force codex`: the 13 experiments from docs/worker-isolation.md, plus non-root, caps, limits, concurrency cap, main-Hermes/`ds`/Docker bypass from the orchestrator, FORCE-config write, credential isolation, and host-side symlink sweep | `tests/live/security.sh` |
| AC-15 | Isolation gate: each broken precondition (Docker down, proxy missing, config edited, network not internal, gateway home mismatch) → exit 3 before any orchestrator or worker starts; mid-run proxy kill → gateway killed, project `blocked`, security event | `gate.*` tests + live |
| AC-16 | Worker creates `ln -s / x` and `ln -s ../other y` → removed after the worker exits, `symlink_escape` events recorded, scanner/collectors never read the targets | `safefs.*`, live |
| AC-7 | Dashboard → `curl http://<LAN-IP>:4777` fails to connect; `Host: evil.com` → 403; POST → 405 | `dashboard.security` |
| AC-8 | Log line containing the real OpenCode key value → rendered page and force.db never contain it | `redact.e2e` (key read in-test, never printed) |
| AC-9 | Every page in §3.4 renders with data from fixtures and degrades to "unavailable" with sources removed | Playwright |
| AC-10 | Disposable repo + tiny approved spec → headless `force claude` reaches `completed` with no human input, ds worker sessions visible on Workers page | P10 live e2e (Claude) |
| AC-13 | `grep -rE '/Users/|<private-project-names>' src dashboard` finds no hardcoded user or project paths (tests use `FORCE_HOME` and temp repos) | `lint.no-hardcoded-paths` |
| AC-11 | Same with `force codex` | P10 live e2e (Codex) |
| AC-12 | After all tests: `git diff` of `~/.claude/CLAUDE.md`, `~/.codex/AGENTS.md`, `~/.codex/config.toml`, `~/.hermes/config*` = unchanged (checksums before/after) | e2e guard |

## 15. Testing requirements
`node --test tests/` (unit/integration/HTTP), `tests/live/*.sh` (real Docker, real workers, real orchestrators; opt-in). Fake `claude`/`codex`/`docker` stubs for unit tests. `FORCE_HOME` temp dir for every test. Red-first for bugs.

## 16. Quality gates (every phase)
- [ ] `git diff --stat` within the phase's files
- [ ] Orchestrator read every hunk touching launch, locks, redaction, dashboard security
- [ ] Phase tests + full suite pass when run by the orchestrator
- [ ] ACs for the phase verified by command, not by worker claim

## 17. Definition of done
All FRs/NFRs implemented, AC-1..AC-12 verified by the orchestrator, suite green, no TODOs/stubs, PROGRESS.md final entry, `force` on PATH from `~/force`.

## 18. Explicitly prohibited 🔒
- Commands beyond §3.1 (no `force usage/doctor/start/...`).
- Any command execution, write, or approval action from the dashboard.
- Editing `ds` beyond the approved line (lane context db from `${HERMES_HOME:-$HOME/.hermes}`; backup `~/.local/bin/ds.bak-force-20261128-120154`), `~/ds-lab/**`, Hermes config/profiles/providers, global CLAUDE.md/AGENTS.md, `~/.codex/config.toml`.
- New providers, subscriptions, fallback providers, paid APIs.
- Running FORCE against real projects (other private projects) during the build or tests.
- `bypassPermissions`, `--dangerously-*`, `danger-full-access`, weakening Hermes approvals.
- Hardcoded project paths or names; auto-discovery that registers repos without `force init`.
- Compatibility with, migration from, or reuse of the removed Coding Workforce CLI (`workforce.yaml`, `.workforce*`). Any such files found are ignored and not modified, including EXTERNAL's `.workforce.yaml`.
- Dependencies not in §5.

## 19. Human approval required for 🔒
- This spec (§5–§10, §18) and the repo location.
- Any architecture/security deviation found during the build.
- Genuine blockers (quota, auth, contradictory requirements).

## 20. Open questions
None.
