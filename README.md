# FORCE

FORCE is a global CLI plus a local, read-only dashboard. It sits on top of the validated
`dream_build.md → orchestrator → ds → DeepSeek worker` workflow (`~/ds-lab/WORKFLOW.md`).
Claude Code (Opus 5.5, low effort) or Codex (GPT-6.2 Sol, low effort) runs headless as the orchestrator.
Implementation is delegated to DeepSeek V4.1 Flash (medium reasoning, via Hermes and OpenCode Go) workers, which run in a **dedicated, Docker-isolated Hermes runtime**.

## Install
Requirements: macOS, Node ≥ 22.18 (host: 24.x), pnpm, git, Docker Desktop, plus `claude`, `codex`, `hermes` and `ds` on PATH.
```bash
cd ~/force && pnpm install
(cd dashboard && corepack pnpm@9.15.9 install --frozen-lockfile && corepack pnpm@9.15.9 build)
docker build -t force-worker:1 runtime/image
ln -sf ~/force/bin/force ~/.local/bin/force
```
The CLI has zero runtime dependencies (Node runs the TypeScript directly). State lives in `~/.force/` (`FORCE_HOME` overrides it).

## Commands (exactly seven, plus help/version)
| Command | What it does |
|---|---|
| `force init` | Registers the git repo containing the cwd (works from nested dirs). Safely scans it (secrets, ignored and dependency dirs excluded; symlinks never followed). Reads `dream_build.md` in full and records its sha256. Scaffolds `docs/review/{briefs,runs}/run-ds.sh` and `PROGRESS.md` without overwriting anything. Idempotent. **Spec approval happens here**: set `Status: APPROVED` or `**Status:** APPROVED` in the spec, run `force init` in a real terminal, and type `APPROVE`. A missing TTY, or `FORCE_RUN_ID` set (any FORCE-launched orchestrator or worker), refuses approval. Editing the spec invalidates the approval. |
| `force claude.md` / `force agents.md` | Writes the FORCE-managed section of CLAUDE.md / AGENTS.md, generated from the repo and its spec (project, architecture, security, conventions, testing, delegation, phases, ACs, recovery). Content outside the markers is preserved byte-for-byte, and a backup is written to `~/.force/backups/`. |
| `force claude` / `force codex` | Preflight (approval and hash, lock, binaries, quota), reconciliation, isolated runtime, **fail-closed isolation gate + live canary**, then the headless orchestrator with the injected prompt. A guardian re-checks isolation every 10 s, and the state machine handles completed/failed/blocked/interrupted. FORCE independently verifies the approved plan against a detached Git checkout in the isolated runtime. |
| (Docker) | `force claude`/`force codex` start Docker Desktop automatically if it isn't running (`open -g -a Docker`), wait for a healthy engine (default 180 s, `FORCE_DOCKER_START_TIMEOUT_SEC`), and otherwise mark the project `blocked` with a `docker_unavailable` event, never running workers unisolated. No other command starts Docker. Docker is never stopped by FORCE. |
| `force status` | Project state in the repo, or every project elsewhere (`--json`). |
| `force dashboard` | Serves http://127.0.0.1:4777 (loopback only) and opens your browser. It reuses a healthy running instance and refuses a port held by another process. |

## Typical flow
```bash
cd my-repo            # contains dream_build.md
force init            # set Status: APPROVED, run again in a terminal, type APPROVE
force claude.md       # or: force agents.md
force claude          # or: force codex   (runs to verified completion or a recorded blocker)
force dashboard
```

## Worker execution

Use the absolute worker launcher supplied in the FORCE run prompt. The per-run launcher pins the host clients and checks the project Hermes gateway before asking it to run a worker. The gateway runs worker tools in the project Docker container. FORCE tests the same launcher with a live DeepSeek probe before starting Claude or Codex. On launch, FORCE backs up and upgrades its original generated project runner. A custom project runner stays in place.

## Specification and completion

FORCE reads the entire approved Markdown specification and binds authorization to its SHA-256. Headings, numbering and a phase list are optional. Claude and Codex use the same plan in `~/.force/plans/<project-id>/<spec-hash>/implementation-plan.json`. The plan traces requirements and acceptance conditions to source lines, records work and commits, and specifies checks for FORCE to rerun. The original specification stays approved and unchanged.

FORCE records completion for the verified commit and plan hash. The dashboard and `force status` show this receipt. If independent checks fail, FORCE returns their diagnostics to the orchestrator for up to two correction runs. Earlier completion markers do not establish a verified receipt.

## Configuration
`~/.force/config.json` (optional): `{"worker":{"cpus":2,"memoryMb":2048,"pids":512,"maxConcurrent":3},"orchestrator":{"allowDomains":[]}}`.
Per-project CONNECT allowlist (normally empty): `~/.force/projects/<id>/egress.allow`. It is edited by you, never by an orchestrator or worker.

## Documentation
- `dream_build.md`: approved internal architecture
- `docs/implementation-plan.md`: persistent plan and verification protocol
- `docs/worker-isolation.md`: isolation research and final runtime
- `docs/gateway-lifecycle-repair.md`: gateway ownership, recovery and live lifecycle verification
- `docs/security-report.md`: security verification
- `docs/e2e-report.md`: end-to-end results and the acceptance-criteria matrix
- `PROGRESS.md`: phase log

## Known limitations
See `docs/security-report.md` §Limitations.
