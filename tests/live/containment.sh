#!/bin/bash
# Run after tests/live/plan.sh. Uses only the disposable project's Docker network.
set -euo pipefail
test_root="$(cd "$1" && pwd -P)"
case "$test_root" in /private/tmp/force-plan-e2e.*) ;; *) exit 2 ;; esac
repo="$test_root/project"
id="$(printf '%s' "$repo" | shasum -a 256 | cut -c1-12)"
network="force-int-$id"
test "$(docker network inspect --format '{{.Internal}}' "$network")" = true
test "$(docker inspect --format '{{.HostConfig.ReadonlyRootfs}}' "force-proxy-$id")" = true
test "$(docker inspect --format '{{len .HostConfig.PortBindings}}' "force-proxy-$id")" = 0
echo "PASS project network is internal and its read-only proxy publishes no host ports"

docker run --rm -i --pull=never --user "$(id -u):$(id -g)" --network "$network" \
  --cap-drop ALL --security-opt no-new-privileges --pids-limit 64 --cpus 0.5 --memory 128m \
  force-worker:1 node --input-type=module - <<'JS'
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { request } from "node:http";

const proc = readFileSync("/proc/self/status", "utf8");
assert.match(proc, /^CapEff:\s+0+$/m);
assert.match(proc, /^NoNewPrivs:\s+1$/m);
assert.notEqual(process.getuid(), 0);
assert.ok(!existsSync("/var/run/docker.sock"));
assert.ok(!existsSync("/Users"));
assert.ok(!Object.keys(process.env).some((name) => /(?:API_KEY|ACCESS_TOKEN|PASSWORD)/i.test(name)));
console.log("PASS non-root, no capabilities, no new privileges, host and credential isolation");

const mirror = "http://force-proxy:8080/npm/is-number";
const metadata = await fetch(mirror, { signal: AbortSignal.timeout(12_000) });
assert.equal(metadata.status, 200);
assert.equal((await metadata.json()).name, "is-number");
assert.equal((await fetch(mirror, { method: "POST" })).status, 405);
assert.equal((await fetch(mirror, { headers: { authorization: "Bearer disposable-probe" } })).status, 400);
console.log("PASS public package metadata, rejected writes and credential headers");

const tunnel = await new Promise((resolve, reject) => {
  const req = request({ host: "force-proxy", port: 3128, method: "CONNECT", path: "example.com:443" });
  req.on("connect", (res, sock) => { sock.destroy(); resolve(res.statusCode); });
  req.on("error", reject);
  req.setTimeout(5000, () => req.destroy(new Error("proxy timeout")));
  req.end();
});
assert.equal(tunnel, 403);
await assert.rejects(fetch("https://example.com", { signal: AbortSignal.timeout(5000) }));
console.log("PASS unapproved CONNECT and direct external HTTPS denied");
JS
