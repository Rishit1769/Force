import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const OUT = join(ROOT, "dashboard", "out");

/** One static-export page per dashboard route (Overview is `index`). */
const PAGES = [
  "index",
  "projects",
  "projects/command",
  "orchestrators",
  "workers",
  "lanes",
  "tasks",
  "logs",
  "git",
  "tests",
  "usage",
  "blockers",
  "system",
] as const;

test("dashboard static export: one html file per page", (t) => {
  if (!existsSync(OUT)) {
    t.skip("dashboard/out missing — run `pnpm -C dashboard build` first, then re-run this test");
    return;
  }

  assert.equal(PAGES.length, 13, "dashboard is a 13-page UI");

  const missing: string[] = [];
  const tiny: string[] = [];
  for (const page of PAGES) {
    const file = join(OUT, `${page}.html`);
    if (!existsSync(file)) {
      missing.push(`${page}.html`);
      continue;
    }
    if (statSync(file).size < 512) tiny.push(`${page}.html`);
  }

  assert.deepEqual(missing, [], `missing exported pages: ${missing.join(", ")}`);
  assert.deepEqual(tiny, [], `exported pages that look empty: ${tiny.join(", ")}`);

  // The shipped UI must not pull anything from another origin. The SVG
  // namespace (`http://www.w3.org/2000/svg`) is an identifier, not a fetch.
  for (const page of PAGES) {
    const html = readFileSync(join(OUT, `${page}.html`), "utf8").replace(
      /https?:\/\/www\.w3\.org\/[^"'\s]*/g,
      "",
    );
    const external = html.match(/https?:\/\//g) ?? [];
    assert.deepEqual(external, [], `${page}.html references an external URL`);
  }
});
