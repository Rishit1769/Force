import { test } from "node:test";
import assert from "node:assert/strict";
import {
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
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
