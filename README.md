# FORCE

FORCE is a global CLI plus a local, read-only dashboard. It sits on top of the validated
`dream_build.md → orchestrator → domain lane → DeepSeek worker` workflow (`~/ds-lab/WORKFLOW.md`).
Claude Code (Opus 5.5, low effort) or Codex (GPT-6.2 Sol, low effort) runs headless as the orchestrator.
Implementation is delegated to DeepSeek V4.1 Flash (low reasoning, via Hermes and OpenCode Go) workers through the main Hermes installation (`~/.hermes`, unchanged).

## Install
Requirements: macOS, Node ≥ 22.18 (host: 24.x), pnpm, git, plus `claude`, `codex`, and `hermes` on PATH. Docker is not used.
```bash
cd ~/force && pnpm install
(cd dashboard && corepack pnpm@9.15.9 install --frozen-lockfile && corepack pnpm@9.15.9 build)
ln -sf ~/force/bin/force ~/.local/bin/force
```
The CLI has zero runtime dependencies (Node runs the TypeScript directly). State lives in `~/.force/` (`FORCE_HOME` overrides it).

## Commands (exactly seven, plus help/version)
| Command | What it does |
|---|---|
| `force init` | Registers the git repo containing the cwd (works from nested dirs). Safely scans it (secrets, ignored and dependency dirs excluded; symlinks never followed). Reads `dream_build.md` in full and records its sha256. Scaffolds `docs/review/{briefs,runs}/run-ds.sh` and `PROGRESS.md` without overwriting anything. Idempotent. **Spec approval happens here**: set `Status: APPROVED` or `**Status:** APPROVED` in the spec, run `force init` in a real terminal, and type `APPROVE`. A missing TTY, or `FORCE_RUN_ID` set (any FORCE-launched orchestrator or worker), refuses approval. Editing the spec invalidates the approval. |
| `force claude.md` / `force agents.md` | Writes the FORCE-managed section of CLAUDE.md / AGENTS.md, generated from the repo and its spec (project, architecture, security, conventions, testing, delegation, phases, ACs, recovery). Content outside the markers is preserved byte-for-byte, and a backup is written to `~/.force/backups/`. |
| `force claude` / `force codex` | Preflight (approval and hash, project lock, binaries, quota), reconciliation of any interrupted run, then the headless orchestrator with the injected prompt. A guardian re-checks the approved spec every 10 s. Recoverable errors (incomplete work, failed independent checks, an unavailable session) are retried from the saved plan up to two more times; the state machine records completed/failed/blocked/interrupted. FORCE independently re-runs the plan's checks in a fresh clone of the verified commit. |
| `force status` | Project state in the repo, or every project elsewhere (`--json`). |
| `force dashboard` | Serves http://127.0.0.1:4777 (loopback only) and opens your browser. It reuses a current running instance, safely restarts a verified outdated dashboard after an upgrade, and refuses a port held by another process. |

## Typical flow
```bash
cd my-repo            # contains dream_build.md
force init            # set Status: APPROVED, run again in a terminal, type APPROVE
force claude.md       # or: force agents.md
force claude          # or: force codex   (runs to verified completion or a recorded blocker)
force dashboard
```

## Dashboard over Tailscale Serve

Keep FORCE on its default listener at `127.0.0.1:4777`. To enable access
through Tailscale Serve, put the exact HTTPS hostname shown by `tailscale serve
status` in `~/.force/dashboard-trusted-hosts` (or
`$FORCE_HOME/dashboard-trusted-hosts`). Use one DNS hostname per line, for
example `workstation.example-tailnet.ts.net`. Entries are case-insensitive.
The file accepts bare hostnames and blank lines. Wildcards, URLs and ports
are invalid. An absent or empty file allows only local dashboard requests.
The dashboard reads the file at startup. After editing it, stop the running
dashboard process and start `force dashboard` again.

For a new Serve setup, run `tailscale serve --bg http://127.0.0.1:4777`.
Use `tailscale serve status` and `tailscale funnel status` to confirm the
route is marked tailnet-only. Keep Funnel disabled for this route and
restrict TCP port 443 on the serving device to the intended users and
devices with tailnet grants or ACLs. See the [Tailscale Serve documentation](https://tailscale.com/docs/features/tailscale-serve).

The allowlist protects against DNS rebinding. Remote authentication and
authorization are enforced by Tailscale and the tailnet policy. FORCE trusts
the local machine and ignores forwarded host, protocol, client address and
identity headers when deciding access. If a request includes an Origin, it
must match its local HTTP or configured HTTPS origin. Pages, assets, API
reads and live streams share these checks. The HTTP interface accepts only
GET and HEAD.

## Worker execution

The orchestrator delegates through the absolute per-run worker launcher given in its prompt. It calls the installed Hermes CLI (Hermes → OpenCode Go → `deepseek-v4.1-flash`, low reasoning) with the repository path and the brief's task scope, writes the worker output to the brief's `.out` file and ends it with an `EXIT=` line. Terminal output shows the current phase and task, orchestrator messages, worker launch and completion, test results, commits, retries and blockers. Set `DS_REASONING` when launching FORCE to request a different effort for that run. On launch, FORCE backs up and upgrades its original generated project runner; a custom project runner stays in place.

### Persistent worker domains

Begin each brief with `FORCE-Task: <plan task ID>` and `FORCE-Domain: <stable slug>`.
Sequential tasks reuse a compatible Hermes session in that domain. Independent
tasks can run on other domains or a justified stable slot using
`FORCE-Lane-Slot: 2` and `FORCE-Parallel-Reason: <reason>`. Each lane and each
task is locked during execution. FORCE reclaims a lock when its recorded
worker identity and child process group have exited, or the host has
rebooted. A delayed heartbeat alone never frees a lock. Interrupted worker
sessions rotate on retry, and existing output is archived beside the output
file before a retry writes a new log.

Run `force recover-worker --dry-run TASK_ID...` from the registered repository
to inspect both registries. If a launch stopped before writing a task record,
pass `--lane LANE` for one task using the exact lane (including any slot) from
its brief. The command reports an unresolved lane explicitly. `--apply` can
archive a current SQLite lease during an active run when the kernel identity
and any recorded child group establish that its owner has terminated. A SQLite
write transaction serializes recovery with current launchers.

Legacy launchers acquire empty directories under
`FORCE_HOME/domain-workers/<project-id>/locks/` with atomic `mkdir`. These
directories have no owner metadata and are never reclaimed during active
runs. To recover one, let the project run and workers finish naturally. Keep
standalone launchers from starting during the maintenance window, including
older per-run scripts. Then run:

```sh
force recover-worker --dry-run --legacy-quiesced --lane LANE TASK_ID
force recover-worker --apply --legacy-quiesced --lane LANE TASK_ID
force recover-worker --dry-run --lane LANE TASK_ID
```

Proceed with apply only when inspection reports a recoverable legacy lock.
Apply holds the project run lock, checks for legacy workers and Hermes
sessions, and atomically archives the empty directory in `recovered-locks/`.
Unexpected directory contents or a live or unproven current lease keep the
legacy entry blocked. The first maintenance pass also activates the current launcher protocol. It
preserves historical scripts and saves their original environment files as
`worker.env.historical`. Invoking a retired snapshot exits 78 before starting a
worker. The original `locks` path becomes a file, which prevents directory-based
launchers from acquiring any name. Remaining legacy entries stay under
`legacy-locks/` and remain visible to recovery. Current launchers require a
matching installed protocol before they start. Review partial output
and evidence, then resume with a fresh FORCE invocation.

A contended task returns exit 75 and appears in the dashboard with its lane,
reason, owner where available, and recovery eligibility. FORCE skips automatic
correction runs while the contention remains unresolved.

FORCE seeds primers from the approved plan and stores them under
`~/.force/domain-workers/<project-id>/primers/<spec-hash>/`. After reviewing,
verifying and committing a task, use the per-run worker launcher with
`--primer <domain> <verified task ID> <absolute notes file>` to save a concise
replacement. Existing compatible sessions keep their pinned revision. The new
revision applies on the next fresh session. Changes to the approved spec or
runtime compatibility rotate the lane. The four-task, six-hour and 120k context
rotation limits remain in place.

The Usage, Lanes and Project Command Centre pages display task-boundary records
separately from historical session totals. First-request figures depend on
Hermes logging the request. Unavailable values are omitted. Go allowance is
shown only from provider-reported data and cannot be derived from token counts.

The launcher is copied at run startup. Existing runs and the global `ds`
installation keep their current behavior. Domain lanes take effect on the next
FORCE launch and do not import legacy `ds` session state.

### Execution model and its limits

FORCE has one execution architecture: everything runs on this Mac as your user. **Host execution provides no hard filesystem or network isolation.** Orchestrators run unattended (Claude with `--permission-mode bypassPermissions`, Codex with `-s danger-full-access` and no approval prompts), and DeepSeek workers use Hermes's normal host tools. The protections are operational rules given to every orchestrator and worker, not enforcement:

- workers get explicit repository paths and task scopes;
- credentials are never placed in prompts, and FORCE redacts known secrets from logs and the dashboard;
- no intentional changes to other repositories and no destructive operations outside the project;
- no push or deploy without your explicit authorization (commits stay local);
- the approved `dream_build.md` is never edited, and its approval is bound to its SHA-256;
- completion is recorded only after FORCE's own independent checks pass.

## Specification and completion

FORCE reads the entire approved Markdown specification and binds authorization to its SHA-256. Headings, numbering and a phase list are optional. Claude and Codex use the same plan in `~/.force/plans/<project-id>/<spec-hash>/implementation-plan.json`. The plan traces requirements and acceptance conditions to source lines, records work and commits, and specifies checks for FORCE to rerun. The original specification stays approved and unchanged.

FORCE records completion for the verified commit and plan hash. The dashboard and `force status` show this receipt. If independent checks fail, FORCE returns their diagnostics to the orchestrator for up to two correction runs. Earlier completion markers do not establish a verified receipt.

## Documentation
- `dream_build.md`: approved internal architecture
- `docs/implementation-plan.md`: persistent plan and verification protocol
- `docs/security-report.md`, `docs/takeover-report.md`: historical reports from the retired Docker architecture
- `docs/e2e-report.md`: end-to-end results and the acceptance-criteria matrix
- `PROGRESS.md`: phase log

## Known limitations
- No hard filesystem or network isolation (see *Execution model and its limits*).
- Claude Code does not report the applied effort level; `--effort low` is passed but not observable.

## Project Command Centre

Click any project name on the dashboard’s Projects page. Its bookmarkable route
is `/projects/command?id=<project-id>`. The live graph uses the existing FORCE
event stream. The run selector opens historical sessions, including failed and
interrupted runs when recorded. Click an agent or an edge to inspect its evidence.

Solid arrows connect recorded launcher actions and worker results through the
orchestrator. Dashed lines show phase dependencies or shared observed files.
Local tool activity appears on the agent and in the feed. Older records may
lack an event timestamp or a link between a session and a task. The graph leaves
those details unreported. Resource samples cover attributable live worker
launcher processes. Project token charts omit account subscription quotas.
