# FORCE implementation plan

The launcher provides a plan directory for the approved project and full specification hash. Use your shell to write `implementation-plan.json` there using a temporary file in the same directory and rename it into place. The directory stays available across runs and orchestrators. Workers see only the project repository. Verify source references against the approved file before delegating and recheck evidence after a restart.

Use state `draft` and set `reviewedThroughLine` to the last line already reviewed when saving an incomplete plan. A draft can have empty requirement, phase, condition and check arrays. It is a checkpoint for the next session. Run `"$FORCE_NODE" "$FORCE_PLAN_VALIDATOR" --draft` to check its structure. The normal validator and worker launcher require a complete `active` plan with full review and an acceptance mapping for every applicable requirement. A legacy `active` plan with partial review is read as a draft without rewriting its file.

Use this JSON structure. Line ranges are inclusive and one-based. The final line count includes an empty final line when the file ends in a newline.

```json
{
  "version": 1,
  "specHash": "<full approved SHA-256>",
  "reviewedThroughLine": 42,
  "state": "active",
  "requirements": [
    {"id": "R-1", "description": "Describe the approved requirement", "source": {"startLine": 8, "endLine": 10}}
  ],
  "exclusions": [],
  "phases": [
    {
      "id": "P1",
      "description": "Describe the implementation phase",
      "state": "pending",
      "dependsOn": [],
      "tasks": [
        {
          "id": "T1",
          "description": "Describe the task",
          "state": "pending",
          "components": ["src/feature"],
          "requirementIds": ["R-1"],
          "commits": [],
          "evidence": []
        }
      ]
    }
  ],
  "conditions": [
    {
      "id": "AC-1",
      "description": "Describe an observable, approved acceptance condition",
      "source": {"startLine": 26, "endLine": 27},
      "requirementIds": ["R-1"],
      "checkIds": ["test-suite"]
    }
  ],
  "checks": [
    {"id": "test-suite", "kind": "test", "command": "node --test"}
  ],
  "blockers": [],
  "ambiguities": []
}
```

Use existing IDs for named FR, NFR and AC entries. Assign stable IDs to unnumbered requirements and conditions. Review every part of the specification, including scope, architecture, security, applicability, examples and release verification. Use the smallest useful source ranges. Exclusions have the same structure as requirements plus a `reason` field explaining why they are inapplicable. Conditions must describe actual behavior and trace back to approved requirements. For distributed or implied acceptance, derive a reproducible check whose behavior follows from the cited text.

Task and phase states are `pending`, `running`, `blocked` and `verified`. Verified tasks carry full Git commit IDs reachable from HEAD and recorded orchestrator evidence. A task for an existing implementation may cite the existing commit after independent review. Finish each phase's dependencies before starting it. Capture genuine blockers and material ambiguities as text. Use `test`, `quality`, `security` or `acceptance` for check kinds and list executable checks in execution order. Include every required verification command and quality gate. Each check starts from its own isolated checkout, so include its setup in the same command. Combine setup with an explicitly required test using a newline or shell AND so FORCE can match the test to the spec. A command must fail if any required assertion fails. Keep credentials out of commands and evidence.

Use `ready_for_verification` after all phases and tasks are verified, each requirement has at least one condition, every condition has a check, the plan includes a test, and blockers and ambiguities are resolved. Commit project changes and record the verification handoff in PROGRESS.md before exiting. FORCE independently runs every listed command on this host in a fresh, detached clone of the verified commit. Untracked review notes and local files stay outside that checkout. FORCE records a completion receipt in its registry when those commands pass for the same plan, approved specification and Git revision. The receipt is the final plan and progress record. Task evidence and a verification request remain orchestrator observations until a receipt is recorded. FORCE can check structural coverage and traceability mechanically. The orchestrator still reviews the meaning of the specification, the scope of work, and whether the checks actually test the acceptance conditions.
