# Execution workstation

`force dashboard` serves a read-only view of what FORCE has recorded. It cannot
start, stop, approve, edit or unlock anything.

## Screens

Switch screens with the activity bar or `Alt+1` to `Alt+7`.

| Screen | Shows | Source |
|---|---|---|
| Execution timeline | One lane per worker domain, blocks from recorded start times and durations | Worker task records, run records |
| Task dependency graph | Phases by dependency depth, tasks with their state | The approved implementation plan |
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

## API

All routes are GET or HEAD, under the same Host and Origin checks as the rest of
the dashboard, and pass through secret redaction.

| Route | Returns |
|---|---|
| `/api/projects/:id/execution` | Attempts, lock contention records, live workers, brief and output listings |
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
