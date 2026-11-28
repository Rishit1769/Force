import { createHash } from "node:crypto";
import { readFileBytesInside } from "./safefs.ts";

export interface Phase {
  id: string;
  goal: string;
}

export interface SpecItem {
  id: string;
  line: number;
  text: string;
}

export interface Spec {
  text: string;
  hash: string;
  status: string | null;
  statusApproved: boolean;
  approvalIssue: string | null;
  phases: Phase[];
  acceptance: SpecItem[];
  requirements: SpecItem[];
  acIds: string[];
  testCommand: string | null;
  requiredCommands: string[];
}

export const SPEC_FILE = "dream_build.md";

/** Keep one entry per source line so evidence can refer to the original document. */
function markdownLines(text: string): string[] {
  let fence: string | undefined;
  let comment = false;
  return text.split(/\r?\n/).map((line) => {
    const marker = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (fence !== undefined) {
      if (marker !== null && marker[1][0] === fence[0] && marker[1].length >= fence.length &&
          marker[2].trim() === "") fence = undefined;
      return "";
    }
    if (!comment && marker !== null) {
      fence = marker[1];
      return "";
    }
    let visible = "";
    for (const part of line.split(/(<!--|-->)/)) {
      if (part === "<!--") comment = true;
      else if (part === "-->") comment = false;
      else if (!comment) visible += part;
    }
    return visible;
  });
}

function heading(line: string): { level: number; title: string } | null {
  const match = /^ {0,3}(#{1,6})\s+(.+?)\s*#*\s*$/.exec(line);
  if (match === null) return null;
  return {
    level: match[1].length,
    title: match[2].replace(/^(?:chapter\s+)?\d+(?:\.\d+)*(?:[.):]|\s)*\s*[-–—:]?\s*/i, ""),
  };
}

/** Heading matches are hints for displays. They never define the build scope. */
export function sectionText(text: string, title: RegExp): string | null {
  const lines = text.split(/\r?\n/);
  const headings = markdownLines(text).map(heading);
  const start = headings.findIndex((entry) => entry !== null && title.test(entry.title));
  if (start === -1) return null;
  const level = headings[start]!.level;
  const end = headings.findIndex((entry, index) => index > start && entry !== null && entry.level <= level);
  return lines.slice(start + 1, end === -1 ? undefined : end).join("\n").trim();
}

export function readSpec(root: string): Spec | null {
  const bytes = readFileBytesInside(root, SPEC_FILE);
  if (bytes === null) return null;

  const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  const hash = createHash("sha256").update(bytes).digest("hex");
  const lines = markdownLines(text);
  const declarations = lines.flatMap((line) => {
    const match = /^ {0,3}(?:\uFEFF)?(?:Status:|\*\*Status:\*\*|\*\*Status\*\*:)\s*(.*)$/i.exec(line);
    return match === null ? [] : [match[1].trim()];
  });
  const approvalIssue = declarations.length > 1 ? "Multiple Status declarations in dream_build.md."
    : declarations[0] !== undefined && /^APPROVED\b/i.test(declarations[0]) &&
        !/^APPROVED(?:\s+\(by\s+[^()|]+\))?$/i.test(declarations[0])
      ? "Ambiguous APPROVED declaration in dream_build.md." : null;
  const status = declarations.length === 1 ? declarations[0] : null;

  const phases: Phase[] = [];
  const acceptance: SpecItem[] = [];
  const requirements: SpecItem[] = [];
  let testCommand: string | null = null;
  const requiredCommands = new Set<string>();
  let testHeading: number | null = null;
  for (const [index, line] of lines.entries()) {
    const header = heading(line);
    if (header !== null) {
      if (testHeading !== null && header.level <= testHeading) testHeading = null;
      if (/^(?:test(?:ing|s)?(?:\b)|(?:release )?verification\b|quality gates\b)/i.test(header.title)) {
        testHeading = header.level;
      }
    }

    const table = /^\s*\|\s*([^|]+)\|\s*([^|]+)/.exec(line);
    if (table !== null && /^P\d+$/.test(table[1].trim())) {
      phases.push({ id: table[1].trim(), goal: table[2].trim() });
    }
    const declaration = table?.[1] ?? line.replace(/^\s*(?:#{1,6}\s+|[-*+]\s+|\d+\.\s+)?/, "");
    const ids = /^(?:\*\*|`)?((?:(?:AC|FR|NFR)-\d+[a-z]?)(?:\s*[/,]\s*(?:AC|FR|NFR)-\d+[a-z]?)*)\b/i.exec(declaration.trim());
    for (const match of (ids?.[1] ?? "").matchAll(/(?:AC|FR|NFR)-\d+[a-z]?/gi)) {
      const id = match[0].replace(/^[a-z]+/i, (prefix) => prefix.toUpperCase()).replace(/[A-Z]$/, (suffix) => suffix.toLowerCase());
      const items = id.startsWith("AC-") ? acceptance : requirements;
      items.push({ id, line: index + 1, text: table?.[2]?.trim() ?? line.trim() });
    }

    if (testHeading !== null) {
      for (const match of line.matchAll(/`([^`]+)`/g)) {
        // A display hint. The orchestrator reviews its applicability in context.
        if (/^(?:node\s+--test\b|(?:pnpm|npm|bun|yarn)\s+(?:run\s+)?test\b|pytest\b|go\s+test\b|cargo\s+test\b)/.test(match[1].trim())) {
          const command = match[1].trim();
          testCommand ??= command;
          const before = line.slice(0, match.index).replace(/^\s*[-*]?\s*/, "");
          if (/^(?:run|execute)\s+$/i.test(before)) requiredCommands.add(command);
        }
      }
    }
  }

  return {
    text, hash, status, approvalIssue,
    statusApproved: approvalIssue === null && status !== null && /^APPROVED\b/i.test(status),
    phases, acceptance, requirements, acIds: [...new Set(acceptance.map((item) => item.id))], testCommand, requiredCommands: [...requiredCommands],
  };
}
