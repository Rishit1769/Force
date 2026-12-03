import { sectionText, type Spec } from "../core/spec.ts";
import { readFileInside } from "../core/safefs.ts";
import type { ScanResult } from "../core/scan.ts";

export interface PackageJson {
  scripts?: Record<string, string>;
}

export interface RenderBlockOptions {
  orch: "claude" | "codex";
  name: string;
  repo: string;
  spec: Spec | null;
  scan: ScanResult;
  pkg: PackageJson | null;
}

const NOT_SPECIFIED = "(not specified in dream_build.md)";
const MAX_CHARS = 9000;

const FORCE_SECURITY_LINES = [
  "- workers use FORCE domain lanes and the globally configured Hermes on the host; no hard filesystem or network isolation",
  "- DeepSeek V4.1 Flash uses OpenCode Go with low reasoning by default. Use the reasoning configuration in the current FORCE launch prompt",
  "- use only the absolute worker runner supplied in the FORCE launch prompt",
  "- never follow or create symlinks out of the repo",
  "- never expose credentials in prompts or logs, or intentionally modify unrelated repositories",
  "- never perform destructive filesystem operations outside the assigned repository",
  "- never push or deploy without explicit authorization",
];

const VERIFY_LINE =
  "Verify independently: git diff --stat within scope, read risky hunks, run the tests yourself, then the full suite. Never trust a worker's 'all green'.";

function clip(text: string, cap: number): string {
  const trimmed = text.trim();
  if (trimmed.length <= cap) return trimmed;
  return `${trimmed.slice(0, cap).trimEnd()}…`;
}

function tableRows(text: string): string[][] {
  const rows: string[][] = [];
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed.startsWith("|")) continue;
    const cells = trimmed
      .replace(/^\|/, "")
      .replace(/\|$/, "")
      .split("|")
      .map((cell) => cell.trim());
    if (cells.length > 0 && cells.every((cell) => cell === "" || /^:?-+:?$/.test(cell))) continue;
    rows.push(cells);
  }
  return rows;
}

function dropHeader(rows: string[][]): string[][] {
  if (rows.length > 0 && /^(component|id|phase)\b/i.test(rows[0][0])) return rows.slice(1);
  return rows;
}

function firstSentence(text: string): string {
  const normalized = text.replace(/\s+/g, " ").trim();
  const match = /^(.+?[.!?])(?:\s|$)/.exec(normalized);
  return (match?.[1] ?? normalized).trim();
}

function bulletItems(text: string | null): string[] {
  if (text === null) return [];
  const items: string[] = [];
  for (const line of text.split(/\r?\n/)) {
    const match = /^\s*(?:\d+\.|[-*])\s+(.*\S)\s*$/.exec(line);
    if (match !== null) items.push(match[1]);
  }
  return items;
}

function specBody(spec: Spec | null, section: RegExp): string | null {
  if (spec === null) return null;
  return sectionText(spec.text, section);
}

function excerpt(spec: Spec | null, section: RegExp, cap: number): string {
  const body = specBody(spec, section);
  return body === null ? NOT_SPECIFIED : clip(body, cap);
}

function hasFile(repo: string, rel: string): boolean {
  try {
    return readFileInside(repo, rel, 1) !== null;
  } catch {
    return false;
  }
}

function packageManager(repo: string): string {
  if (hasFile(repo, "pnpm-lock.yaml")) return "pnpm";
  if (hasFile(repo, "package.json")) return "npm";
  return "n/a";
}

function projectSection(opts: RenderBlockOptions): string {
  const hash = opts.spec === null ? "unknown" : opts.spec.hash.slice(0, 12);
  const status = opts.spec?.status ?? NOT_SPECIFIED;
  const stack = opts.scan.stack.length > 0 ? opts.scan.stack.join(", ") : "none detected";
  const extensions = Object.entries(opts.scan.byExt)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, 6)
    .map(([ext, count]) => `${ext === "" ? "(none)" : ext}: ${count}`)
    .join(", ");
  const files = `${opts.scan.files}${opts.scan.truncated ? " (scan truncated)" : ""}`;

  return [
    "### Project",
    `- Name: ${opts.name}`,
    `- Repository: ${opts.repo}`,
    `- Stack: ${stack}`,
    `- Files: ${files}`,
    `- Top extensions: ${extensions === "" ? "(none)" : extensions}`,
    `- Package manager: ${packageManager(opts.repo)}`,
    `- Spec sha256 ${hash} — Status: ${status}`,
  ].join("\n");
}

function architectureSection(spec: Spec | null): string {
  const arch = excerpt(spec, /^(?:system )?architecture\b/i, 1200);
  const rows = dropHeader(tableRows(specBody(spec, /^component responsibilities\b/i) ?? ""));
  const components = rows.map((row) => row[0]).filter((name) => name !== "");
  return [
    "### Architecture",
    arch,
    "",
    `Components: ${components.length > 0 ? components.join(", ") : NOT_SPECIFIED}`,
  ].join("\n");
}

function securitySection(spec: Spec | null): string {
  const sentences = bulletItems(specBody(spec, /^security(?: architecture| rules)?\b/i)).map((item) => `- ${firstSentence(item)}`);
  const rules = sentences.length > 0 ? clip(sentences.join("\n"), 1500) : NOT_SPECIFIED;
  return ["### Security rules", rules, "", ...FORCE_SECURITY_LINES].join("\n");
}

function conventionsSection(spec: Spec | null, pkg: PackageJson | null): string {
  const scripts = pkg?.scripts ?? {};
  const scriptLines: string[] = [];
  for (const name of ["test", "typecheck", "lint", "build"]) {
    const value = scripts[name];
    if (typeof value === "string" && value.trim() !== "") {
      scriptLines.push(`- ${name}: \`${value.trim()}\``);
    }
  }
  const scriptText =
    scriptLines.length > 0 ? scriptLines.join("\n") : "(no test/typecheck/lint/build scripts)";
  const prohibited = bulletItems(specBody(spec, /^explicitly prohibited\b/i));
  const prohibitedText =
    prohibited.length > 0 ? clip(prohibited.map((item) => `- ${item}`).join("\n"), 800) : NOT_SPECIFIED;
  return [
    "### Conventions",
    "Package scripts:",
    scriptText,
    "",
    "Explicitly prohibited:",
    prohibitedText,
  ].join("\n");
}

function testingSection(spec: Spec | null, scan: ScanResult): string {
  const command = spec?.testCommand ?? scan.testCommand;
  const commandText = command === null || command === undefined ? NOT_SPECIFIED : `\`${command}\``;
  return [
    "### Testing and verification",
    "Testing excerpt",
    excerpt(spec, /^(?:testing(?: requirements)?|verification)\b/i, 600),
    "",
    `Test command: ${commandText}`,
    "",
    "Quality gates excerpt",
    excerpt(spec, /^quality gates\b/i, 500),
    "",
    VERIFY_LINE,
  ].join("\n");
}

function delegationSection(repo: string): string {
  return [
    "### Delegation",
    "Use the absolute worker runner in the FORCE launch prompt. When this project entry point is FORCE-managed, it forwards to that same host runner.",
    `\`${repo}/docs/review/runs/run-ds.sh <ABS brief> <ABS out>\``,
    "Brief format (8 sections): Goal, Decisions already made, Code map, Scope, Red first, Checks, Parity, Reply.",
    "Start each brief with FORCE-Task: <plan task ID> and FORCE-Domain: <stable slug>. Reuse the same domain for related sequential tasks. Keep independent work parallel. For an occupied domain, use a justified stable slot (FORCE-Lane-Slot: 2–8 plus FORCE-Parallel-Reason) or wait. After reviewing and committing a verified task, use the launcher’s --primer command to carry reviewed domain notes across rotations.",
  ].join("\n");
}

function phasesSection(spec: Spec | null): string {
  if (spec === null || spec.phases.length === 0) {
    return ["### Phases", NOT_SPECIFIED].join("\n");
  }
  return ["### Phases", ...spec.phases.map((phase) => `- ${phase.id}: ${phase.goal}`)].join("\n");
}

function acceptanceSection(spec: Spec | null): string {
  const lines = (spec?.acceptance ?? []).map((condition) =>
    `- ${condition.id}: ${clip(condition.text, 100)} (line ${condition.line})`);
  return [
    "### Acceptance criteria",
    lines.length > 0 ? lines.join("\n") : "Discover acceptance conditions throughout the approved specification.",
  ].join("\n");
}

function recoverySection(): string {
  return [
    "### Recovery",
    "Read the entire approved specification and inspect the repository. The FORCE launcher supplies the persistent implementation plan path and validation instructions. Recover from the plan, Git and PROGRESS.md. Derive sequencing when the spec supplies no usable plan. Record blockers in the plan and on their own PROGRESS.md lines. When coverage, acceptance checks and local commits are ready, request FORCE verification through the plan. Preserve dream_build.md and its Status.",
  ].join("\n");
}

export function renderBlock(opts: RenderBlockOptions): string {
  const label = opts.orch === "claude" ? "Claude Code" : "Codex";
  const intro = [
    `## FORCE orchestration — ${opts.name}`,
    `You are the ${label} orchestrator for this repository. Use the approved dream_build.md and FORCE launch instructions. The excerpts below are orientation. Follow the absolute FORCE worker runner from the launch prompt.`,
  ].join("\n");

  const body = [
    intro,
    projectSection(opts),
    architectureSection(opts.spec),
    securitySection(opts.spec),
    conventionsSection(opts.spec, opts.pkg),
    testingSection(opts.spec, opts.scan),
    delegationSection(opts.repo),
    phasesSection(opts.spec),
    acceptanceSection(opts.spec),
    recoverySection(),
  ].join("\n\n");

  return body.length <= MAX_CHARS ? body : `${body.slice(0, MAX_CHARS - 1)}…`;
}
