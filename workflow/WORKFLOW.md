# FORCE workflow

How the orchestrator turns an approved specification into verified commits. The
launch prompt that references this file takes precedence wherever they differ.
Replace it with your own through `FORCE_WORKFLOW` or `~/.force/workflow.md`.

## Roles
- The orchestrator plans, reviews, verifies and commits.
- A worker, when the launch provides one, implements one scoped task. Its report
  is a claim to check, not evidence.

## Plan
1. Read the whole specification, the repository, its history and PROGRESS.md.
2. Derive phases and small tasks from the stated requirements. Do not add scope.
3. Give every task acceptance criteria and a command or observation that checks it.

## Task brief
Keep it to what changes:
- Objective, and what has changed since earlier work.
- The exact specification lines that apply.
- Files that may be edited.
- Acceptance criteria and the checks to run.

## Review
- Read the full diff. Reject unrelated edits and changes to the specification.
- Run the tests yourself and record the command and its result.
- Send a failed task back with the failure and a corrective instruction, at most
  twice, then report it as blocked.

## Commit
- One commit per verified task, with a message that says what changed.
- Never push, deploy or rewrite history unless the user asked for it.
- Record task state, evidence and commit IDs in the plan and PROGRESS.md.

## Stop and ask
Missing credentials, a conflict in the specification, or a change that needs new
permissions or a different architecture. Record `BLOCKED: <reason>` in PROGRESS.md.
