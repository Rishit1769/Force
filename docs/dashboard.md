# Execution workstation

`force dashboard` serves a read-only view of what FORCE has recorded. It cannot
start, stop, approve, edit or unlock anything. It has eight screens.

## Screens

Switch screens with the activity bar or `Alt+1` to `Alt+8`.

| Screen | Shows | Source |
|---|---|---|
| Execution timeline | One lane per worker domain, blocks from recorded start times and durations | Worker task records, run records |
| Task dependency graph | Phases by dependency depth, tasks with their state | The approved implementation plan |
| Command network | The orchestrator and one node per worker lane, with replay of dispatches, exits and worker tool calls | Task records, Hermes sessions, run records |
| Worker sessions | Every recorded attempt; sort and filter | Task records, live process check, lane leases |
| Execution inspector | Attempt history, output and artifacts for one task | Task records, `docs/review/briefs` and `docs/review/runs` |
| Lock registry | Project run lock, lane leases, legacy directory locks, recoveries | `worker-locks.sqlite`, the registry |
| Logs | Orchestrator events and stderr, worker output | Run directory, `docs/review/runs` |
| Project and plan explorer | Projects, approval, plan, runs, check results, commits | Registry, specification, plan, Git |

## Reading it correctly

- Worker lanes, attempts and leases exist only for `unattended` runs. `checked`
  runs have none, and `container` runs keep their state where this dashboard
  does not read it.
- Dependencies are declared between phases, not individual tasks. The
  orchestrator decides what to run; the graph shows the plan.
- A worker exit code of 0 is shown as "unverified". Only a task the plan records
  as verified is "completed".
- An attempt with no recorded exit and no live process is "interrupted", and its
  end time is shown as unknown.
- Lock ownership comes from process and boot identity. Heartbeats are
  diagnostic.
- Log lines show a type or time only when the line itself carries one. No
  severity levels are inferred.
- Earlier output of a task is available only when a retry archived it.
- When the connection drops, the last data stays on screen and elapsed times stop.

## Command network

![Command network with a selected worker lane](images/command-network.png)

The orchestrator sits in the centre, with one node per worker lane of the
selected run. Select a node, a line, a packet or an event row to inspect it; drag
to pan, scroll to zoom. Replay and the scrubber show the run at an earlier time.

**What has been verified.** The screen has been checked in headless Chromium with
seeded data, and its replay against recorded Codex runs. Claude Code
compatibility has only been fixture-tested. Behaviour while a run is live has not
been verified.

**Observed and inferred.** Solid lines are recorded dispatches between the
orchestrator and a lane. Workers cannot message each other. Dashed lines tagged
"inferred" come from the plan's phase dependencies, appear for the selected lane,
and are not communication. Calling a later attempt a correction is also an
inference from the repeated task ID, and is labelled "link inferred".

**Time.** Every event on the timeline has a recorded time: dispatches and exits
from worker task records, tool calls from the worker's Hermes session, checks
from the registry. What has no time is not given one:

- Orchestrator events often carry no timestamp, so report reads are counted per
  run and never drawn.
- The plan records which tasks are verified, not when. A replay shows a task as
  completed only from the time of FORCE's completion receipt. The latest view
  shows the current record, labelled "current records".
- Worker tool calls without a timestamp are left out and counted.
- At most the latest 500 session messages are read for each attempt, for at most
  60 attempts of a run. The event stream says when either limit was reached.
- Report reads are counted from the latest 2 MB of orchestrator events. A longer
  log gives a lower bound, which is labelled.

## API

All routes are GET or HEAD, under the same Host and Origin checks as the rest of
the dashboard, and pass through secret redaction.

| Route | Returns |
|---|---|
| `/api/projects/:id/execution` | Attempts, lock contention records, live workers, brief and output listings |
| `/api/projects/:id/network` | Timed worker tool calls and report-read counts for a run |
| `/api/projects/:id/locks` | Run lock, leases (never the lease token), legacy locks, recoveries |
| `/api/projects/:id/logs` | Log sources for a run |
| `/api/projects/:id/logs?source=…` | The tail of one listed source: at most 512 KiB and 4,000 lines |

`source` must be one of the listed identifiers. Symlinks are not listed and
paths are never taken from the request.

Redaction is pattern based and best effort. Worker output and logs can contain
anything an agent printed, so treat access to the dashboard as access to them.

## Layout

Panel sizes, collapsed panels, zoom, wrapping and the selected project are kept
in the browser's local storage. The inspector starts collapsed below 1100 px.
The layout is designed for desktop windows around 1440×900.
