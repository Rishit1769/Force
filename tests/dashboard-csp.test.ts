import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { AddressInfo } from "node:net";
import { createServer } from "../src/server/api.ts";
import { loadDashboardBuild, htmlPolicy } from "../src/server/dashboardBuild.ts";

function compatible(html: string, policy: string): void {
  const scriptPolicy = policy.split(";").find(p => p.trim().startsWith("script-src "))!;
  assert.ok(scriptPolicy);
  assert.doesNotMatch(scriptPolicy, /unsafe-inline|unsafe-eval/);
  for (const match of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)) {
    if (/\bsrc=/i.test(match[1])) continue;
    const hash = createHash("sha256").update(match[2].replace(/\r\n?/g, "\n")).digest("base64");
    assert.ok(scriptPolicy.includes(`'sha256-${hash}'`), `blocked script: ${hash}`);
  }
  assert.match(policy, /connect-src 'self'/);
  assert.match(policy, /object-src 'none'/);
}

async function start(t: { after: (fn: () => Promise<void>) => void }, dir: string, home: string) {
  const server = createServer({ port: 0, staticDir: dir, forceHome: home });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise<void>(resolve => { server.closeAllConnections(); server.close(() => resolve()); }));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

test("served production HTML permits every hydration script on all 13 routes", async t => {
  const home = mkdtempSync(join(tmpdir(), "force-csp-"));
  t.after(async () => { rmSync(home, { recursive: true, force: true }); });
  const base = await start(t, resolve("dashboard/out"), home);
  for (const path of ["/", "/projects", "/projects/command", "/orchestrators", "/workers", "/lanes", "/tasks", "/logs", "/git", "/tests", "/usage", "/blockers", "/system"]) {
    const response = await fetch(base + path);
    assert.equal(response.status, 200);
    const html = await response.text();
    assert.match(html, /name="force-build"/);
    const policy = response.headers.get("content-security-policy")!;
    compatible(html, policy);
    assert.equal((await fetch(base + path, { method: "HEAD" })).headers.get("content-security-policy"), policy);
    for (const match of html.matchAll(/src="(\/_next\/[^"?#]+)[^"]*"/g)) {
      assert.equal((await fetch(base + match[1])).status, 200, match[1]);
    }
  }
  assert.equal((await fetch(base + "/favicon.ico")).status, 200);
});

test("rebuilds and additional servers cannot mix CSP, HTML, payloads or chunks", async t => {
  const root = mkdtempSync(join(tmpdir(), "force-csp-snapshot-"));
  t.after(async () => { rmSync(root, { recursive: true, force: true }); });
  const dir = join(root, "out"); mkdirSync(dir);
  const html = (value: string) => `<html><head></head><script>window.test=${JSON.stringify(value)};</script></html>`;
  writeFileSync(join(dir, "index.html"), html("old"));
  writeFileSync(join(dir, "index.txt"), "old payload");
  writeFileSync(join(dir, "chunk.js"), "old chunk");
  const a = await start(t, dir, root);
  const before = await (await fetch(a)).text();
  writeFileSync(join(dir, "index.html"), html("new"));
  writeFileSync(join(dir, "index.txt"), "new payload");
  writeFileSync(join(dir, "chunk.js"), "new chunk");
  const b = await start(t, dir, root);
  for (const [base, value] of [[a, "old"], [b, "new"]]) {
    const response = await fetch(base);
    const body = await response.text();
    compatible(body, response.headers.get("content-security-policy")!);
    assert.ok(body.includes(JSON.stringify(value)));
    assert.equal(await (await fetch(base + "/chunk.js")).text(), value + " chunk");
    assert.equal(await (await fetch(base + "/index.txt")).text(), value + " payload");
  }
  assert.equal(await (await fetch(a)).text(), before);
  assert.notEqual((await (await fetch(a + "/api/health")).json()).dashboard.buildId,
    (await (await fetch(b + "/api/health")).json()).dashboard.buildId);
});

test("CSP uses parser-normalized script text; incomplete exports fail closed", () => {
  const html = '<script>one\r\ntwo\rthree</script><script SRC="/external.js"></script>';
  compatible(html, htmlPolicy(html));
  const root = mkdtempSync(join(tmpdir(), "force-csp-incomplete-"));
  try {
    writeFileSync(join(root, "index.html"), '<script src="/_next/missing.js"></script>');
    assert.throws(() => loadDashboardBuild(root), /Incomplete dashboard export/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
