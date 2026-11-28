export interface PromptArgs {
  kind: "start" | "resume";
  orchestrator: "claude" | "codex";
  repo: string;
  name: string;
  specHash: string;
  testCommand: string | null;
  phases: string[];
  recovery?: string;
  prevRun?: { id: string; state: string; exitCode: number | null };
}

function startText(args: PromptArgs): string {
  const hash12 = args.specHash.slice(0, 12);
  const testCommand =
    args.testCommand === null || args.testCommand.trim() === ""
      ? "the spec's test command"
      : args.testCommand;
  const phases =
    args.phases.length === 0 ? "see §12 of the spec" : args.phases.join(", ");

  return (
    `You are the orchestrator for \`${args.repo}\` (project ${args.name}). ` +
    `Follow ~/ds-lab/WORKFLOW.md exactly. ` +
    `dream_build.md (sha256 ${hash12}) is APPROVED and authoritative. ` +
    `Determine the current state from PROGRESS.md and git log, then build every remaining phase autonomously: ` +
    `write briefs in docs/review/briefs/, delegate each to a DeepSeek worker with ` +
    "`docs/review/runs/run-ds.sh <ABS brief> <ABS out>` " +
    `(workers run in FORCE's isolated Docker runtime; \`ds\` is already configured, do not try other ways to run workers), ` +
    `wait for the \`EXIT=\` line, verify independently (diff scope, risky hunks, run tests yourself: ${testCommand}), ` +
    `commit locally per phase (never push) and append a PROGRESS.md row. ` +
    `Do not ask the human except for architecture/security deviations or genuine blockers; ` +
    `on a blocker write \`BLOCKED: <reason>\` on its own line in PROGRESS.md and stop. ` +
    `When every acceptance criterion in §14 is verified by command, ` +
    `change the spec's Status line to \`COMPLETE\` and write a final PROGRESS.md entry containing the word COMPLETE. ` +
    `Phases: ${phases}.`
  );
}

export function renderPrompt(args: PromptArgs): string {
  const body = startText(args);
  if (args.kind === "start") return body;

  const state = args.prevRun?.state ?? "interrupted";
  const id = args.prevRun?.id ?? "unknown";
  const exit = args.prevRun?.exitCode === null || args.prevRun?.exitCode === undefined
    ? "unknown"
    : String(args.prevRun.exitCode);
  const recovery =
    args.recovery === undefined || args.recovery.trim() === ""
      ? "(no recovery report available)"
      : args.recovery.trim();

  return (
    `Resuming after ${state} (previous run ${id}, exit ${exit}). ` +
    `FORCE reconciled the repository; this report, not your memory, is the source of truth:\n` +
    `${recovery}\n` +
    `Review any dirty files before anything else; never commit unreviewed worker output.\n\n` +
    body
  );
}
