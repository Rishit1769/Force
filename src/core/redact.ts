import { readFileSync } from "node:fs";

const REDACTED = "[REDACTED]";

const TOKEN_PATTERNS: RegExp[] = [
  // Not inside a word: "task-<id>" lock names must stay readable.
  /(?<![A-Za-z0-9])sk-[A-Za-z0-9_-]{16,}/g,
  /ghp_[A-Za-z0-9]{20,}/g,
  /github_pat_[A-Za-z0-9_]{20,}/g,
  /xox[abpr]-[A-Za-z0-9-]{10,}/g,
  /Bearer\s+[A-Za-z0-9._~+/=-]{12,}/g,
  /eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g,
];

const KEYED_VALUE =
  /(api[_-]?key|token|secret|password|passwd|authorization)(["']?\s*[:=]\s*["']?)[^\s"',]{6,}/gi;

function collectLiterals(file: string, into: Set<string>): void {
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch {
    return;
  }
  for (const line of text.split(/\r?\n/)) {
    const match = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line);
    if (match === null) continue;
    let value = match[2].trim();
    if (
      value.length >= 2 &&
      ((value.startsWith('"') && value.endsWith('"')) ||
        (value.startsWith("'") && value.endsWith("'")))
    ) {
      value = value.slice(1, -1);
    }
    if (value.length >= 8) into.add(value);
  }
}

export function buildRedactor(secretFiles: string[], values: string[] = []): (s: string) => string {
  const literals = new Set<string>(values.filter((value) => value.length >= 8));
  for (const file of secretFiles) collectLiterals(file, literals);
  const ordered = [...literals].sort((a, b) => b.length - a.length);

  return (input: string): string => {
    let output = input;
    for (const literal of ordered) {
      if (literal === "") continue;
      output = output.split(literal).join(REDACTED);
    }
    output = output.replace(KEYED_VALUE, `$1$2${REDACTED}`);
    for (const pattern of TOKEN_PATTERNS) {
      output = output.replace(pattern, REDACTED);
    }
    return output;
  };
}

export function redactJson<T>(value: T, redactor: (s: string) => string): T {
  if (typeof value === "string") return redactor(value) as T;
  if (Array.isArray(value)) return value.map((item) => redactJson(item, redactor)) as T;
  if (typeof value === "object" && value !== null) {
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      out[key] = redactJson(item, redactor);
    }
    return out as T;
  }
  return value;
}
