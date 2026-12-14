# FORCE

Orchestration infrastructure for autonomous coding agents. FORCE takes an approved specification, runs Claude Code or Codex headless as the orchestrator, has them delegate implementation to worker agents, and records completion only after its own checks pass against a committed revision. A local read-only dashboard shows what every agent is doing.

![Command network: the orchestrator surrounded by one node per worker lane, with an event stream and inspector](docs/images/command-network.png)

**Command Network** places the orchestrator among its worker lanes and replays a
run from FORCE's records: dispatches, tool calls, reports and failures. Solid
lines are recorded dispatches; dashed lines are inferred from the plan. Shown with
seeded data for a fictional project. Claude Code compatibility of this screen has
only been tested with fixtures, and its behaviour during a live run is
unverified. [How to read it](docs/dashboard.md#command-network).

> [!WARNING]
> **FORCE does not sandbox agents on your machine.** By default Claude Code keeps its permission checks and FORCE starts no workers. The full multi-agent workflow needs `--unattended`, which bypasses those checks: agents then act as your user, with access to your files, credentials and network. See [SECURITY.md](SECURITY.md) and [execution modes](docs/execution.md).

**Status:** alpha (0.1.0-alpha.1), developed on macOS. Not production-hardened.

| | State |
|---|---|
| Install from a built package, `init`, `status`, instruction files, dashboard | Tested on macOS and Linux |
| Locks, recovery, plans, verification, environment filtering | Covered by the test suite, which uses stand-ins for the agents |
| Dashboard | Tested in headless Chromium only, with seeded data |
| Command network | Replay also checked against recorded Codex runs. Claude Code: **fixture-tested only**. Live runs: **unverified** |
| Complete runs with real Claude Code, Codex and Hermes agents | **Not repeated for this release** |
| Container mode and its `provider` network policy | **Experimental** |

## Execution workstation

`force dashboard` serves a read-only workstation with eight screens.

![Execution timeline with one lane per worker domain and the selected attempt's details](docs/images/workstation.png)

| Screen | Shows |
|---|---|
| Execution timeline | One lane per worker domain, from recorded start times and durations |
| Task dependency graph | Plan phases by dependency depth |
| Command network | The orchestrator and its worker lanes as a topology, with replay |
| Worker sessions | Every recorded attempt |
| Execution inspector | Attempt history, output and artifacts for one task |
| Lock registry | Run lock, lane leases and recoveries |
| Logs | Orchestrator events and stderr, worker output |
| Project and plan explorer | Approval, plan, runs and check results |

<details>
<summary>The other six screens</summary>

![Task dependency graph grouped by plan phase](docs/images/dependency-graph.png)
![Worker session table](docs/images/worker-sessions.png)
![Execution inspector with attempt history and output](docs/images/execution-inspector.png)
![Lock registry with stale-lock diagnostics](docs/images/lock-registry.png)
![Log view with the selected line's details](docs/images/logs.png)
![Project and plan explorer](docs/images/plan-explorer.png)

</details>

The screenshots show seeded data for a fictional project, not a live agent run.
See [docs/dashboard.md](docs/dashboard.md).

## What it does

- **Spec approval bound to a hash.** A human approves `dream_build.md` in a terminal; editing it revokes the approval.
- **Persistent plan.** Requirements, phases, dependencies, tasks and checks survive interruptions and orchestrator switches.
- **Worker lanes and locks.** Each lane and task is locked while a worker runs; stale locks are recovered using process identity.
- **Bounded recovery.** Interrupted runs are reconciled; failed verification gets up to two correction runs.
- **Independent verification.** The plan's checks are rerun in a fresh clone of the verified commit.
- **Observability.** A read-only loopback [execution workstation](docs/dashboard.md): worker timeline, command network, plan dependency graph, attempts, locks, logs, Git history and recorded token usage.

## Architecture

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

Everything runs on one machine as the invoking user. FORCE validates phase
dependencies and rejects cycles; the orchestrator decides what to delegate and
when; FORCE enforces exclusivity per lane and per task. More in
[docs/architecture.md](docs/architecture.md) and [docs/guarantees.md](docs/guarantees.md).

## Execution modes

| Mode | Select with | Orchestrators | Workers | What limits the agent |
|---|---|---|---|---|
| `checked` (default) | nothing, or `--checked` | Claude Code | none | Claude Code's permission checks |
| `unattended` | `--unattended` | Claude Code, Codex | Hermes | nothing: it acts as your user |
| `container` (experimental) | `--container` | Claude Code, Codex | none | an unprivileged container around the run |

Multi-agent execution needs `unattended`. Details are in
[docs/execution.md](docs/execution.md).

## Security limitations

- No host mode is a sandbox. Unattended agents can read your credential files and
  other repositories, change or delete files, and use the network.
- Environment filtering limits what processes inherit. It does not stop them
  reading files your user can read.
- Container mode mounts the repository writable and leaves the network open
  unless you restrict it. It is not a defence against a kernel or runtime escape.
- Log redaction is by value and pattern, so transformed or partial secrets can
  get through.
- The dashboard has no authentication of its own. Keep it on loopback, or put it
  behind a proxy that controls access.
- The verification clone checks reproducibility. It is not a security boundary.

Run unattended mode only with specifications and repositories you trust. Read
[SECURITY.md](SECURITY.md) first; it also explains how to report a vulnerability.

## Supported integrations

| Role | Integration | Configuration |
|---|---|---|
| Orchestrator | Claude Code (`claude`) | model `claude-opus-5-5`, low effort (fixed) |
| Orchestrator | Codex CLI (`codex`) | model `gpt-6.2-sol`, low effort (fixed) |
| Worker | Hermes Agent (`hermes`) with OpenCode Go | `deepseek-v4.1-flash`, low reasoning by default |

No other worker provider is supported. Each integration needs its own installation, account and billing.

## Requirements

- macOS. On Linux the install checks and test suite pass, but no live agent run has been done. Windows is not supported.
- Node.js 22.18 or newer
- pnpm, Git, and Corepack (for the dashboard's pinned pnpm)
- `claude` or `codex`, plus `hermes` configured for OpenCode Go, on `PATH`

## Install

FORCE is not published to npm yet. Build the package from a clone and install it:

```bash
git clone https://github.com/Rishit1769/Force.git
cd Force
corepack pnpm@9.15.9 install --frozen-lockfile
(cd dashboard && corepack pnpm@9.15.9 install --frozen-lockfile)
corepack pnpm@9.15.9 pack:release                       # writes build/force-<version>.tgz
npm install -g ./build/force-0.1.0-alpha.1.tgz
force --version
```

Uninstall with `npm uninstall -g force`; your state in `~/.force/` is kept. The
package is compiled JavaScript with the built dashboard and has no runtime
dependencies.

For development, run from the checkout instead: build the dashboard
(`cd dashboard && corepack pnpm@9.15.9 build`) and link `bin/force` onto your
`PATH`. Node runs the TypeScript directly there.

## Quick start

In a Git repository whose root holds a `dream_build.md` specification:

```bash
cp "$(npm root -g)/force/workflow/dream_build.template.md" dream_build.md
force init          # registers the repository; nothing runs yet
# Finish the spec, set "**Status:** APPROVED", commit it, then in a real terminal:
force init          # type APPROVE
force claude.md     # or: force agents.md
force status
force dashboard     # http://127.0.0.1:4777
force claude        # checked mode, no workers
force claude --unattended   # or: force codex --unattended  (full workflow)
```

Both commands spend provider quota. To keep unattended mode as your default, and to use your own workflow file, see [execution modes, environment and workflow](docs/execution.md).

## Commands

| Command | Purpose |
|---|---|
| `force init` | Register the repository, scan it, record the spec hash, and take approval. Idempotent. |
| `force claude.md` / `force agents.md` | Write the FORCE-managed section of `CLAUDE.md` / `AGENTS.md`, preserving other content. |
| `force claude` / `force codex` | Preflight, reconcile, and run the orchestrator. `--checked`, `--unattended` or `--container` picks the mode; `--fresh` starts a new session; `--yes` continues past the quota warning. |
| `force modes` | Explain the execution modes and show your current settings. |
| `force container build` | Build the image for container mode (experimental). |
| `force status [--json]` | Show project state. |
| `force recover-worker` | Inspect or recover worker locks (dry run unless `--apply`). |
| `force dashboard [--port N]` | Serve the read-only dashboard on loopback. |

## Configuration

State lives in `~/.force/`.

| Setting | Effect |
|---|---|
| `FORCE_HOME` | Use a different state directory. |
| `DS_REASONING` | Worker reasoning effort for one run, e.g. `DS_REASONING=medium force claude`. |
| `HERMES_HOME` | Use a different Hermes installation directory. |
| `FORCE_EXECUTION_MODE` | `checked`, `unattended` or `container`. |
| `FORCE_WORKFLOW` | Absolute path of the workflow file to follow. |
| `FORCE_ENV_FORWARD` | Extra environment variables to pass to agents, comma separated. |
| `~/.force/config.json` | Default mode, forwarded variables, worker web tools, container limits, [MCP servers](docs/execution.md#mcp-servers). |
| `~/.force/workflow.md` | Your workflow file, used instead of the bundled one. |
| `~/.force/dashboard-trusted-hosts` | Extra dashboard hostnames, one per line (see below). |

Example trusted-hosts file:

```text
workstation.example-tailnet.ts.net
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

## Worker domains and lock recovery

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

The dashboard shows token usage per attempt where Hermes records it. First-request
figures depend on Hermes logging the request, and unavailable values are omitted.

The launcher is copied at run startup. Existing runs keep their current behavior. Domain lanes take effect on the next
FORCE launch.

## Development

```bash
pnpm typecheck
(cd dashboard && corepack pnpm@9.15.9 typecheck && corepack pnpm@9.15.9 build)
pnpm test           # build the dashboard first; one test serves its output
```

See [CONTRIBUTING.md](CONTRIBUTING.md).

## License

[Apache-2.0](LICENSE). See [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
