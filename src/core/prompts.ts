export interface PromptArgs {
  kind: "start" | "resume";
  orchestrator: "claude" | "codex";
  repo: string;
  name: string;
  specHash: string;
  planPath: string;
  planGuide: string;
  planValidation: string;
  workerRunner: string;
  workerProof: string;
  recovery?: string;
  prevRun?: { id: string; state: string; exitCode: number | null };
}

function startText(args: PromptArgs): string {
  return `You are the orchestrator for \`${args.repo}\` (project ${args.name}).
dream_build.md (sha256 ${args.specHash}) is APPROVED and authoritative. Preserve its bytes and Status.
Follow ~/ds-lab/WORKFLOW.md for delegation, review and verification, and use this plan and completion protocol for any specification layout. These instructions supersede any legacy FORCE-managed instructions or earlier session turns about numbered sections or changing the specification.

Read the entire approved specification in bounded chunks through its last line, and inspect the existing repository, Git history and PROGRESS.md. Identify applicable requirements, architecture and security constraints, distributed acceptance conditions and verification obligations. Reuse explicit phases and implementation dependency guidance wherever applicable, including an ordered sequence described in prose. Derive the remaining phase and task structure from the requirements. Source sequencing and checks from the approved scope and repository. Do not add requirements, make architectural deviations or change permissions.

Read the plan format at \`${args.planGuide}\`. Plan path: \`${args.planPath}\`. Write updates atomically, keep this plan across interruptions and orchestrator switches, and review previous evidence against the current Git history. Save incomplete planning as state draft and use the validator with --draft to check a checkpoint. Review and resolve inherited blockers against this launch before activating the plan. At launch the plan was ${args.planValidation}. Before each delegation, update and structurally validate the plan with \`"$FORCE_NODE" "$FORCE_PLAN_VALIDATOR"\`. Read the relevant source ranges to validate semantic coverage and check applicability. Put ordinary investigation and sequencing in the plan without requesting human approval.

FORCE verified this run's worker path before launching you. Evidence: ${args.workerProof}.
The host ds and Hermes CLI are clients. The dedicated FORCE Hermes gateway owns the Docker backend and executes worker tools inside the inspected project container. A host executable path and missing Docker access from your shell are expected. Login shells can reorder PATH. Use the absolute runner below and do not resolve or invoke a bare ds or Hermes.

Delegate scoped implementation with /bin/bash followed by the absolute runner path ${JSON.stringify(args.workerRunner)} and the absolute brief and output paths. Wait for EXIT=, independently review diffs, run the applicable tests yourself, and correct failures. Run parallel tasks only when their dependencies and file scopes allow it. Commit relevant implementation locally without pushing. Record task and phase states, evidence, commit IDs and progress as you go.

On a genuine blocker record it in the plan and on its own PROGRESS.md line as BLOCKED: <reason>, then stop. Ask only for architecture or permission changes, material conflicts, credentials or genuine blockers. Missing named phases or a central acceptance section alone are ordinary planning inputs.

Once all applicable requirements and security constraints are covered by verified acceptance conditions, record the checks and evidence in the plan and write that verification was requested in PROGRESS.md. Set the plan state to ready_for_verification and exit cleanly. FORCE reruns the listed checks and records the outcome for the approved specification and committed revision. Preserve dream_build.md exactly.`;
}

export function renderPrompt(args: PromptArgs): string {
  const body = startText(args);
  if (args.kind === "start") return body;

  const state = args.prevRun?.state ?? "interrupted";
  const id = args.prevRun?.id ?? "unknown";
  const exit = args.prevRun?.exitCode === null || args.prevRun?.exitCode === undefined
    ? "unknown"
    : String(args.prevRun.exitCode);
  const recovery = args.recovery?.trim() || "(no recovery report available)";

  return (
    `Resuming after ${state} (previous run ${id}, exit ${exit}). ` +
    `FORCE reconciled the repository; use the stored plan and this report to recover:\n` +
    `${recovery}\n` +
    `Review any dirty files before anything else; never commit unreviewed worker output.\n\n` +
    body
  );
}
