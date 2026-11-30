import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { renderBlock, type PackageJson } from "../src/cli/blockcontent.ts";
import { readFileInside } from "../src/core/safefs.ts";
import { safeScan } from "../src/core/scan.ts";
import { readSpec, sectionText } from "../src/core/spec.ts";

const FIXTURE = `# Fixture build

**Status:** APPROVED

## 6. System architecture
The CLI dispatches to core modules. Keep this text short.

## 7. Component responsibilities
| Component | File(s) | Responsibility |
|---|---|---|
| Registry | \`src/core/registry.ts\` | database |
| Scanner | \`src/core/scan.ts\` | scanning |

## 8. Security architecture
1. **Dashboard:** binds 127.0.0.1 only. More detail follows.
2. **Isolation gate:** fail closed. More detail follows.
- **Symlinks:** never follow a link out of the repo.

## 12. Development phases
| Phase | Goal | Exit criteria |
|---|---|---|
| P1 | Core modules | tests |
| P2 | CLI commands | green |

## 14. Acceptance criteria
| ID | Given / When / Then | Verified by |
|---|---|---|
| AC-1 | A fresh repo works | test |
| AC-2 | The second thing happens | test |

## 15. Testing requirements
Run \`pnpm test\` before every commit.

## 16. Quality gates (every phase)
- [ ] diff within scope
- [ ] full suite green

## 18. Explicitly prohibited 🔒
- Never push.
- Never hardcode project paths.
`;

interface Fixture {
  root: string;
  render: (orch?: "claude" | "codex", specText?: string) => string;
}

function setup(t: { after: (fn: () => void) => void }, specText = FIXTURE): Fixture {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "force-block-")));
  execFileSync("git", ["init", "-q", root], { stdio: "ignore" });
  writeFileSync(join(root, "dream_build.md"), specText);
  writeFileSync(
    join(root, "package.json"),
    JSON.stringify({ name: "fixture", scripts: { test: "pnpm test", typecheck: "tsc --noEmit" } }),
  );
  writeFileSync(join(root, "pnpm-lock.yaml"), "");
  t.after(() => rmSync(root, { recursive: true, force: true }));

  return {
    root,
    render(orch = "claude", nextSpec = specText) {
      if (nextSpec !== specText) writeFileSync(join(root, "dream_build.md"), nextSpec);
      const spec = readSpec(root);
      const scan = safeScan(root);
      const pkgText = readFileInside(root, "package.json");
      const pkg = pkgText === null ? null : (JSON.parse(pkgText) as PackageJson);
      return renderBlock({ orch, name: "fixture", repo: root, spec, scan, pkg });
    },
  };
}

test("renderBlock emits every managed section in order", (t) => {
  const { root, render } = setup(t);
  const out = render();

  const headings = [
    "### Project",
    "### Architecture",
    "### Security rules",
    "### Conventions",
    "### Testing and verification",
    "### Delegation",
    "### Phases",
    "### Acceptance criteria",
    "### Recovery",
  ];
  let previous = -1;
  for (const heading of headings) {
    const index = out.indexOf(heading);
    assert.ok(index > previous, `${heading} present and ordered`);
    previous = index;
  }

  assert.match(out, new RegExp(`Repository: ${root.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`));
  assert.match(out, /Stack: node/);
  assert.match(out, /Package manager: pnpm/);
  assert.match(out, /sha256 [0-9a-f]{12}/);
  assert.match(out, /Status: APPROVED/);
  assert.match(out, /Registry, Scanner/);
  assert.match(out, /- test: `pnpm test`/);
  assert.match(out, /- typecheck: `tsc --noEmit`/);
  assert.match(out, /Never push\./);
  assert.match(out, /- P1: Core modules/);
  assert.match(out, /- P2: CLI commands/);
  assert.match(out, /- AC-1: A fresh repo works/);
  assert.match(out, /- AC-2: The second thing happens/);
});

test("renderBlock includes the fixed security and verification lines", (t) => {
  const { render } = setup(t);
  const out = render();

  assert.match(out, /workers use FORCE domain lanes and the globally configured Hermes on the host/);
  assert.match(out, /use only the absolute worker runner supplied in the FORCE launch prompt/);
  assert.match(out, /never follow or create symlinks out of the repo/);
  assert.match(out, /never push/);
  assert.match(
    out,
    /Verify independently: git diff --stat within scope, read risky hunks, run the tests yourself, then the full suite\. Never trust a worker's 'all green'\./,
  );
  assert.match(out, /FORCE-Domain: <stable slug>/);
  assert.match(out, /--primer/);
});

test("renderBlock uses the orchestrator wording", (t) => {
  const { render } = setup(t);
  assert.match(render("claude"), /You are the Claude Code orchestrator/);
  const codex = render("codex");
  assert.match(codex, /You are the Codex orchestrator/);
  assert.ok(!codex.includes("Claude Code"));
});

test("renderBlock clips a huge §6 and stays under 9000 chars", (t) => {
  const huge = FIXTURE.replace(
    "The CLI dispatches to core modules. Keep this text short.",
    "x".repeat(20_000),
  );
  const { render } = setup(t, huge);
  const out = render();
  assert.ok(out.length <= 9000, `expected <= 9000 chars, got ${out.length}`);
  assert.ok(out.includes("…"));
});

test("a missing §8 renders the placeholder", (t) => {
  const withoutSecurity = FIXTURE.replace(/## 8\. Security architecture[\s\S]*?(?=## 12\.)/, "");
  const { render } = setup(t, withoutSecurity);
  const out = render(undefined, withoutSecurity);
  const start = out.indexOf("### Security rules");
  const end = out.indexOf("### Conventions");
  assert.ok(start >= 0 && end > start);
  assert.match(out.slice(start, end), /\(not specified in dream_build\.md\)/);
});

test("sectionText returns the body up to the next same-or-higher heading", () => {
  const text = [
    "# Title",
    "## 6. Architecture",
    "alpha",
    "### 6.1 Detail",
    "beta",
    "## 7. Components",
    "gamma",
    "",
  ].join("\n");
  assert.equal(sectionText(text, /^Architecture$/), "alpha\n### 6.1 Detail\nbeta");
  assert.equal(sectionText(text, /^Components$/), "gamma");
  assert.equal(sectionText(text, /^Security$/), null);
  assert.equal(sectionText(text, /^Quality gates$/), null);
});
