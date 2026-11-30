import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { compact, groupOf, openTelemetry, parsePs, querySeries, writeSamples, RAW_RETENTION_MS } from "../src/core/telemetry.ts";
import { concurrency, hermesLogEntries, runUsage, usageMetrics, windowOf, type UsageRecord } from "../src/server/metrics.ts";
import type { Run } from "../src/core/registry.ts";

const rec = (over: Partial<UsageRecord>): UsageRecord => ({
  id: "s", kind: "worker", source: "opencode-go", projectId: "p", projectName: "proj", model: "m", provider: "opencode-go",
  start: 0, end: null, tokens: { freshInput: 0, cachedInput: 0, output: 0, reasoning: 0 }, modelCalls: 1, toolCalls: 2, label: "s", reported: true,
  ...over,
});

test("windowOf picks a bucket giving ~48 points and aligns the start", () => {
  const now = Date.UTC(2026, 0, 2, 12, 0, 0);
  const w = windowOf("24h", null, now);
  assert.equal(w.bucketMs, 30 * 60_000);
  assert.equal(w.from % w.bucketMs, 0);
  assert.equal(windowOf("15m", null, now).bucketMs, 60_000);
  assert.equal(windowOf("bogus", null, now).range, "24h");
  const all = windowOf("all", now - 3 * 86_400_000, now);
  assert.ok(all.from <= now - 3 * 86_400_000);
});

test("usage totals never double-count cached or reasoning tokens; unreported runs are excluded", () => {
  const now = Date.UTC(2026, 0, 2, 12, 0, 0);
  const win = windowOf("1h", null, now);
  const records = [
    rec({ id: "a", start: now - 30 * 60_000, tokens: { freshInput: 100, cachedInput: 900, cacheWrite: 25, output: 50, reasoning: 20 } }),
    rec({ id: "b", kind: "orchestrator", source: "codex", start: now - 10 * 60_000, tokens: { freshInput: 10, cachedInput: 90, output: 5, reasoning: 1 } }),
    rec({ id: "c", kind: "orchestrator", source: "codex", start: now - 5 * 60_000, reported: false }),
    rec({ id: "old", start: now - 3 * 3600_000, tokens: { freshInput: 1e6, cachedInput: 0, output: 0, reasoning: 0 } }),
  ];
  const m = usageMetrics(records, win);
  assert.equal(m.totals.total, 100 + 900 + 25 + 50 + 10 + 90 + 5, "total = fresh + cached + output");
  assert.equal(m.totals.reasoning, 21, "reasoning is reported, not added to total");
  assert.equal(m.totals.sessions, 2);
  assert.deepEqual(m.unreported.map((u) => u.id), ["c"]);
  assert.equal(m.series.reduce((n, r) => n + (r.total ?? 0), 0), m.totals.total, "series sums to the total");
  const cache = Object.fromEntries(m.cache.map((c) => [c.name, c.ratio]));
  assert.equal(cache["opencode-go"], 900 / 1025);
  assert.equal(cache.codex, 0.9);
});

test("runUsage treats Codex cached_input_tokens as part of input and Claude result usage as the session total", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "force-runusage-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const codex = join(dir, "codex.jsonl");
  writeFileSync(codex, [
    JSON.stringify({ type: "turn.completed", usage: { input_tokens: 1000, cached_input_tokens: 800, output_tokens: 50, reasoning_output_tokens: 20 } }),
    JSON.stringify({ type: "turn.completed", usage: { input_tokens: 500, cached_input_tokens: 400, output_tokens: 10 } }),
  ].join("\n") + "\n");
  const run = (id: string, eventsPath: string): Run => ({ id, projectId: "p", orchestrator: "codex", sessionId: null, resumedSession: false, eventsPath, model: null, effort: null, pid: null, promptKind: "start", prevRunId: null, recoveryId: null, specHash: null, startedAt: "2026-01-01T00:00:00Z", endedAt: null, exitCode: null, endState: null });
  const u = runUsage(run("r-codex", codex), null);
  assert.deepEqual(u?.tokens, { freshInput: 300, cachedInput: 1200, output: 60, reasoning: 20 });
  assert.equal(u?.turns, 2);
  const claude = join(dir, "claude.jsonl");
  writeFileSync(claude, JSON.stringify({ type: "result", num_turns: 7, usage: { input_tokens: 40, cache_creation_input_tokens: 60, cache_read_input_tokens: 5000, output_tokens: 900 } }) + "\n");
  const c = runUsage(run("r-claude", claude), null);
  assert.deepEqual(c?.tokens, { freshInput: 40, cacheWrite: 60, cachedInput: 5000, output: 900, reasoning: 0 });
});

test("concurrency is the true peak of simultaneous intervals, not bucket overlap", () => {
  const base = Date.UTC(2026, 0, 1, 0, 0, 0);
  const win = { range: "1h", from: base, to: base + 3600_000, bucketMs: 30 * 60_000 };
  // three sequential workers inside the first bucket never overlap → peak 1; two overlapping in the second → peak 2
  const records = [
    rec({ id: "1", start: base + 1 * 60_000, end: base + 5 * 60_000 }),
    rec({ id: "2", start: base + 6 * 60_000, end: base + 10 * 60_000 }),
    rec({ id: "3", start: base + 11 * 60_000, end: base + 15 * 60_000 }),
    rec({ id: "4", start: base + 31 * 60_000, end: base + 50 * 60_000 }),
    rec({ id: "5", start: base + 40 * 60_000, end: base + 55 * 60_000 }),
    rec({ id: "o", kind: "orchestrator", start: base, end: null }),
  ];
  const c = concurrency(records, win, base + 3600_000);
  assert.deepEqual(c.map((x) => x.workers), [1, 2, 0]);
  assert.deepEqual(c.map((x) => x.orchestrators), [1, 1, 1]);
});

test("telemetry stores batches, queries buckets and keeps raw rows bounded", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "force-telemetry-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const db = openTelemetry(join(dir, "t.db"));
  t.after(() => db.close());
  const now = Date.now();
  const hour = Math.floor(now / 3600_000) * 3600_000 - 3600_000; // previous full hour
  writeSamples(db, [
    { ts: hour + 10 * 60_000, kind: "sys.cpu", key: "host", value: 10 },
    { ts: hour + 11 * 60_000, kind: "sys.cpu", key: "host", value: 30 },
    { ts: now - RAW_RETENTION_MS - 10 * 3600_000, kind: "sys.cpu", key: "host", value: 99 },
  ]);
  const series = querySeries(db, "sys.cpu", hour, now, 3600_000);
  assert.equal(series.length, 1);
  assert.equal(series[0].host, 20, "average within the bucket");
  compact(db, now);
  const raw = db.prepare("SELECT COUNT(*) AS n FROM samples").get() as { n: number };
  assert.equal(raw.n, 2, "expired raw samples are pruned");
});

test("process lines are grouped by agent and logs parse with levels", (t) => {
  const rows = parsePs([
    "  101  12.5 20480 node /Users/x/.force/runs/r1/plan-tools/runtime/worker.ts /r/docs/review/briefs/a.md",
    "  102   0.1 10240 /Users/x/.hermes/hermes-agent/.hermes/bin/python3 -m hermes chat",
    "  103   3.0 40960 node /Users/x/.local/bin/force dashboard",
    "  104   1.0 1024 /opt/homebrew/bin/codex exec -C /r",
    "  105   0.0 512 /usr/bin/ssh-agent",
  ].join("\n"));
  assert.deepEqual(rows.map((r) => r.group), ["worker", "hermes", "force", "codex"]);
  assert.equal(groupOf("/bin/zsh"), null);
  const home = mkdtempSync(join(tmpdir(), "force-hlogs-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  mkdirSync(join(home, "logs"));
  writeFileSync(join(home, "logs", "agent.log"), "2026-11-30 22:00:00,123 INFO gateway.run: hello SECRET\nnot a log line\n");
  writeFileSync(join(home, "logs", "errors.log"), "2026-11-30 22:00:01,000 ERROR [s1] agent.loop: boom\n");
  const entries = hermesLogEntries(home, (s) => s.replace("SECRET", "[REDACTED]"));
  assert.deepEqual(entries.map((e) => [e.level, e.source, e.logger]), [["INFO", "agent", "gateway.run"], ["ERROR", "errors", "agent.loop"]]);
  assert.equal(entries[0].message, "hello [REDACTED]");
});
