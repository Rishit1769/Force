# Execution and recovery behaviour

These describe what the code does today. They are not security guarantees
against a malicious or malfunctioning agent, which runs with your permissions.

## Execution
- A launch requires an approval matching the current SHA-256 of `dream_build.md`.
- One orchestrator per project at a time (project lock).
- Completion is recorded only after FORCE reruns the plan's checks in a fresh
  clone of the committed revision.
- Instructions not to push, deploy, or touch other repositories are prompt rules.
  Nothing enforces them.

## Locks and recovery
- A worker lock is reclaimed only when the owning process and its child process
  group have exited, or the machine has rebooted. A late heartbeat alone never
  frees a lock.
- A contended task exits 75 and is reported as blocked rather than retried.
- Interrupted runs are reconciled against the repository and stored plan on the
  next launch. Existing output is archived before a retry.
- Failed verification gets up to two correction runs.

## Dashboard
- Binds to `127.0.0.1`, accepts GET and HEAD only, and checks Host and Origin.
- It has no authentication of its own.

## Known limitations
- No isolation on the host. Environment filtering does not restrict files or network.
- Checked mode is Claude Code only and has no workers.
- Container mode is experimental, has no workers and does not restrict egress by default.
- Orchestrator models are fixed in code; workers support only Hermes with OpenCode Go.
- Developed on macOS. The test suite passes on Linux; no live agent run has been done there.
- `npm install -g` does not work, because Node will not strip types under `node_modules`.
- Claude Code does not report the applied effort level.
- Redaction covers known secrets and patterns, not every possible secret.
