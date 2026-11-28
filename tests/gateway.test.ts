import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { gatewayHealthy, gatewayState, startGateway } from "../src/core/runtime/gateway.ts";

const executable = fileURLToPath(new URL("./fixtures/bin/hermes", import.meta.url));

test("stale ready state cannot satisfy startup, and consecutive shutdowns finish before return", async (t) => {
  const home = mkdtempSync(join(tmpdir(), "force-gateway-state-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const socket = createServer();
  socket.listen(join(home, "gateway.sock"));
  await once(socket, "listening");
  writeFileSync(join(home, "gateway_state.json"), JSON.stringify({
    pid: 2147483646, start_time: 1, hermes_home: home, gateway_state: "running",
  }));
  const previous = process.env.FAKE_GATEWAY_DELAY;
  process.env.FAKE_GATEWAY_DELAY = "0.3";
  let handle;
  try {
    const before = Date.now();
    handle = await startGateway(home, executable);
    assert.ok(Date.now() - before >= 250);
    assert.equal(gatewayState(home)?.pid, handle.child.pid);
    assert.ok(gatewayHealthy(home, handle.child.pid!, handle.startTime));
    assert.equal(gatewayHealthy(home, handle.child.pid!, 1), false);
    const pid = handle.child.pid!;
    await handle.stop();
    await handle.stop();
    assert.throws(() => process.kill(pid, 0));
    const next = await startGateway(home, executable);
    try {
      assert.notEqual(next.child.pid, pid);
      assert.equal(next.reused, false);
      assert.ok(gatewayHealthy(home, next.child.pid!, next.startTime));
    } finally {
      await next.stop();
    }
  } finally {
    await handle?.stop();
    socket.close();
    if (previous === undefined) delete process.env.FAKE_GATEWAY_DELAY;
    else process.env.FAKE_GATEWAY_DELAY = previous;
  }
});

test("healthy idle gateways are borrowed, busy gateways are preserved, and other homes never match", async (t) => {
  const home = mkdtempSync(join(tmpdir(), "force-gateway-reuse-"));
  const other = mkdtempSync(join(tmpdir(), "force-gateway-other-"));
  t.after(() => { rmSync(home, { recursive: true, force: true }); rmSync(other, { recursive: true, force: true }); });
  const original = await startGateway(home, executable);
  try {
    const borrowed = await startGateway(home, executable);
    assert.equal(borrowed.reused, true);
    assert.equal(borrowed.child.pid, original.child.pid);
    await borrowed.stop();
    assert.ok(gatewayHealthy(home, original.child.pid!, original.startTime));
    assert.equal(gatewayHealthy(other, original.child.pid!), false);
    const path = join(home, "gateway_state.json");
    const state = JSON.parse(readFileSync(path, "utf8"));
    writeFileSync(path, JSON.stringify({ ...state, active_agents: 1 }));
    await assert.rejects(startGateway(home, executable), /busy/);
    process.kill(original.child.pid!, 0);
  } finally {
    await original.stop();
  }
});

test("interrupted startup cleans only the newly spawned gateway", async (t) => {
  const home = mkdtempSync(join(tmpdir(), "force-gateway-abort-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const old = process.env.FAKE_GATEWAY_DELAY;
  process.env.FAKE_GATEWAY_DELAY = "5";
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 150);
  try {
    await assert.rejects(startGateway(home, executable, controller.signal), /did not publish/);
    assert.equal(gatewayState(home), null);
  } finally {
    clearTimeout(timer);
    if (old === undefined) delete process.env.FAKE_GATEWAY_DELAY;
    else process.env.FAKE_GATEWAY_DELAY = old;
  }
});

test("a live identity for another home is refused without signalling it", async (t) => {
  const home = mkdtempSync(join(tmpdir(), "force-gateway-foreign-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  writeFileSync(join(home, "gateway_state.json"), JSON.stringify({
    pid: process.pid, start_time: 1, hermes_home: tmpdir(), gateway_state: "running",
  }));
  await assert.rejects(startGateway(home, executable), /cannot be bound/);
  process.kill(process.pid, 0);
});

test("a transient running publication is not stable gateway readiness", async (t) => {
  const home = mkdtempSync(join(tmpdir(), "force-gateway-transition-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const previous = process.env.FAKE_GATEWAY_TRANSITION;
  process.env.FAKE_GATEWAY_TRANSITION = "1";
  let gateway;
  try {
    const start = Date.now();
    gateway = await startGateway(home, executable);
    assert.ok(Date.now() - start >= 800);
    assert.ok(gatewayHealthy(home, gateway.child.pid!, gateway.startTime));
  } finally {
    await gateway?.stop();
    if (previous === undefined) delete process.env.FAKE_GATEWAY_TRANSITION;
    else process.env.FAKE_GATEWAY_TRANSITION = previous;
  }
});
