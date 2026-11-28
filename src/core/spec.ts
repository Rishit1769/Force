import { createHash } from "node:crypto";
import { readFileInside } from "./safefs.ts";

export interface Phase {
  id: string;
  goal: string;
}

export interface Spec {
  text: string;
  hash: string;
  status: string | null;
  statusApproved: boolean;
  phases: Phase[];
  acIds: string[];
  testCommand: string | null;
}

const SPEC_FILE = "dream_build.md";
const MAX_SPEC_BYTES = 2 * 1024 * 1024;

interface Heading {
  level: number;
  text: string;
}

function parseHeading(line: string): Heading | null {
  const match = /^(#{1,6})\s+(.*\S)\s*$/.exec(line);
  if (match === null) return null;
  return { level: match[1].length, text: match[2].trim() };
}

function sectionLines(lines: string[], prefix: string): string[] {
  let start = -1;
  let level = 0;
  for (let i = 0; i < lines.length; i += 1) {
    const heading = parseHeading(lines[i]);
    if (heading === null) continue;
    if (start === -1) {
      if (heading.text.startsWith(prefix)) {
        start = i + 1;
        level = heading.level;
      }
      continue;
    }
    if (heading.level <= level) return lines.slice(start, i);
  }
  return start === -1 ? [] : lines.slice(start);
}

export function sectionText(specText: string, n: number): string | null {
  const lines = specText.split(/\r?\n/);
  const prefix = `${n}.`;
  let start = -1;
  let level = 0;
  for (let i = 0; i < lines.length; i += 1) {
    const heading = parseHeading(lines[i]);
    if (heading === null) continue;
    if (start === -1) {
      if (heading.text.startsWith(prefix)) {
        start = i + 1;
        level = heading.level;
      }
      continue;
    }
    if (heading.level <= level) return lines.slice(start, i).join("\n").trim();
  }
  return start === -1 ? null : lines.slice(start).join("\n").trim();
}

function tableRows(lines: string[]): string[][] {
  const rows: string[][] = [];
  for (const line of lines) {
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

export function readSpec(root: string): Spec | null {
  const text = readFileInside(root, SPEC_FILE, MAX_SPEC_BYTES);
  if (text === null) return null;

  const hash = createHash("sha256").update(text, "utf8").digest("hex");
  const lines = text.split(/\r?\n/);

  let status: string | null = null;
  for (const line of lines) {
    const marker = "**Status:**";
    const index = line.indexOf(marker);
    if (index !== -1) {
      status = line.slice(index + marker.length).trim();
      break;
    }
  }

  const phases: Phase[] = [];
  for (const row of tableRows(sectionLines(lines, "12."))) {
    if (row.length >= 2 && /^P\d+$/.test(row[0])) {
      phases.push({ id: row[0], goal: row[1] });
    }
  }

  const acIds: string[] = [];
  for (const row of tableRows(sectionLines(lines, "14."))) {
    if (row.length === 0) continue;
    for (const match of row[0].matchAll(/AC-[0-9a-z]+/g)) {
      if (!acIds.includes(match[0])) acIds.push(match[0]);
    }
  }

  let testCommand: string | null = null;
  for (const line of sectionLines(lines, "15.")) {
    for (const match of line.matchAll(/`([^`]+)`/g)) {
      if (match[1].includes("test")) {
        testCommand = match[1].trim();
        break;
      }
    }
    if (testCommand !== null) break;
  }

  return {
    text,
    hash,
    status,
    statusApproved: status !== null && /^APPROVED\b/i.test(status),
    phases,
    acIds,
    testCommand,
  };
}
