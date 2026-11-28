import { test } from "node:test";
import assert from "node:assert/strict";
import {
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
  existsSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readSpec } from "../src/core/spec.ts";

const FIXTURE = `# Dream build

Intro text.

**Status:** APPROVED

## 12. Development phases
| Phase | Goal | Exit criteria |
|---|---|---|
| P1 | Inspection | done |
| P2 | Scaffold | green |
| P3 | Core modules | tests |

## 13. Task dependencies
P2 -> P3.

## 14. Acceptance criteria
| ID | Given / When / Then | Verified by |
|---|---|---|
| AC-1 | first | x |
| AC-1a | second | y |
| AC-14 | third | z |

## 15. Testing requirements
Run \`node --test tests/\` before every push. \`not-a-test\` ignored.

## 16. Quality gates
Nothing here.
`;

function withSpec(text: string, fn: (root: string) => void): void {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "force-spec-")));
  try {
    writeFileSync(join(root, "dream_build.md"), text);
    fn(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

test("readSpec returns null when the spec is missing", () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "force-spec-")));
  try {
    assert.equal(readSpec(root), null);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("readSpec parses an approved spec", () => {
  withSpec(FIXTURE, (root) => {
    const spec = readSpec(root);
    assert.ok(spec);
    assert.equal(spec.text, FIXTURE);
    assert.match(spec.hash, /^[0-9a-f]{64}$/);
    assert.equal(spec.status, "APPROVED");
    assert.equal(spec.statusApproved, true);
    assert.deepEqual(spec.phases, [
      { id: "P1", goal: "Inspection" },
      { id: "P2", goal: "Scaffold" },
      { id: "P3", goal: "Core modules" },
    ]);
    assert.deepEqual(spec.acIds, ["AC-1", "AC-1a", "AC-14"]);
    assert.equal(spec.testCommand, "node --test tests/");
  });
});

test("readSpec reports a DRAFT spec as not approved", () => {
  withSpec(FIXTURE.replace("**Status:** APPROVED", "**Status:** DRAFT"), (root) => {
    const spec = readSpec(root);
    assert.ok(spec);
    assert.equal(spec.status, "DRAFT");
    assert.equal(spec.statusApproved, false);
  });
});

test("readSpec hash changes after a one-byte edit", () => {
  withSpec(FIXTURE, (root) => {
    const before = readSpec(root);
    assert.ok(before);
    writeFileSync(join(root, "dream_build.md"), FIXTURE.replace("Intro text.", "Intro texT."));
    const after = readSpec(root);
    assert.ok(after);
    assert.notEqual(after.hash, before.hash);
    assert.notEqual(after.text, before.text);
  });
});

test("readSpec returns null fields when sections and test line are absent", () => {
  withSpec("# Only a title\n\nNo status here.\n", (root) => {
    const spec = readSpec(root);
    assert.ok(spec);
    assert.equal(spec.status, null);
    assert.equal(spec.statusApproved, false);
    assert.deepEqual(spec.phases, []);
    assert.deepEqual(spec.acIds, []);
    assert.equal(spec.testCommand, null);
  });
});

test("approval supports plain and Markdown declarations without accepting conflicts or examples", () => {
  for (const line of ["Status: APPROVED", "**Status:** APPROVED (by tester, 2026-11-29)", "**Status**: APPROVED"]) {
    withSpec(`# Project
<!-- Status: DRAFT -->
\`\`\`md
Status: COMPLETE
\`\`\`
${line}
`, (root) => {
      assert.equal(readSpec(root)?.statusApproved, true);
    });
  }
  for (const declarations of [
    "Status: APPROVED\n**Status:** DRAFT",
    "Status: APPROVED\nStatus: APPROVED",
    "Status: APPROVED | DRAFT",
  ]) {
    withSpec(declarations, (root) => {
      assert.equal(readSpec(root)?.statusApproved, false);
      assert.ok(readSpec(root)?.approvalIssue);
    });
  }
});

test("phase and acceptance hints are independent of numbering and heading names", () => {
  const moved = FIXTURE.replace("12. Development phases", "41. Execution").replace("14. Acceptance criteria", "Implementation Guarantees")
    .replace("15. Testing requirements", "Chapter 29 — Release verification") +
    "\n## Memory\n- **AC-41:** Recover the latest state.\n";
  withSpec(moved, (root) => {
    const spec = readSpec(root)!;
    assert.deepEqual(spec.acIds, ["AC-1", "AC-1a", "AC-14", "AC-41"]);
    assert.equal(spec.phases.length, 3);
    assert.equal(spec.testCommand, "node --test tests/");
  });
});

const external = process.env.FORCE_SPEC_FIXTURE;
test("actual EXTERNAL approved specification is readable without template sections", {
  skip: external === undefined || !existsSync(join(external, "dream_build.md")),
}, () => {
  const spec = readSpec(external!)!;
  assert.equal(spec.hash, "7166dd3e059e538f6a0e59351564890f0d827d3500068fbce38cbe5db3431f99");
  assert.ok(spec.statusApproved);
  assert.ok(spec.text.includes("29 Release contract and verification matrix"));
  const dependencyOrder = spec.text.slice(spec.text.lastIndexOf("29.9 Internal implementation dependency order")).split("CHAPTER A")[0];
  assert.deepEqual([...dependencyOrder.matchAll(/\((\d+)\)/g)].map((match) => Number(match[1])),
    Array.from({ length: 13 }, (_, index) => index + 1));
  assert.equal(spec.phases.length, 0);
});
