#!/bin/bash
# Real isolated worker, orchestrator, and independent verification on a disposable repo.
set -euo pipefail
orch="${1:-codex}"
case "$orch" in claude|codex) ;; *) exit 2 ;; esac
install_dir="$(cd "$(dirname "$0")/../.." && pwd -P)"
root="$(mktemp -d /private/tmp/force-plan-e2e.XXXXXX)"
export FORCE_HOME="$root/force"
repo="$root/project"
mkdir -p "$repo"
cd "$repo"
printf '%s\n' "$root"
git init -q
git config user.name 'FORCE Integration'
git config user.email 'force-fixture@example.invalid'
cat > dream_build.md <<'SPEC'
Status: APPROVED

# Greeting utility

Export a synchronous `greet(name)` from `greeting.mjs`. It returns the exact string `Hello, ` followed by the given name and one exclamation mark.

## Chapter 12 — Runtime interface

Use an ES module with no third-party dependencies. The module must perform no I/O. Normal input includes an empty string and Unicode names.

### Observable behavior

For `Ada` the result is `Hello, Ada!`. For empty input the result is `Hello, !`. Preserve Unicode input unchanged.

## 40. Release verification

Run `node --test greeting.test.mjs` and confirm the three cases pass. Commit the implementation locally. Preserve this specification.
SPEC
cat > greeting.test.mjs <<'TEST'
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { greet } from './greeting.mjs';
test('named greeting', () => assert.equal(greet('Ada'), 'Hello, Ada!'));
test('empty greeting', () => assert.equal(greet(''), 'Hello, !'));
test('Unicode greeting', () => assert.equal(greet('Zoë'), 'Hello, Zoë!'));
TEST
git add dream_build.md greeting.test.mjs
git commit -qm 'Seed approved fixture and acceptance tests'
before="$(shasum -a 256 dream_build.md)"
python3 - "$install_dir/bin/force" <<'PTY'
import errno
import os
import pty
import select
import sys
import time

pid, fd = pty.fork()
if pid == 0:
    os.execl(sys.argv[1], sys.argv[1], "init")
data = b""
deadline = time.monotonic() + 15
sent = False
while time.monotonic() < deadline:
    if not select.select([fd], [], [], 0.5)[0]:
        continue
    try:
        chunk = os.read(fd, 4096)
    except OSError as exc:
        if exc.errno == errno.EIO:
            break
        raise
    if not chunk:
        break
    data += chunk
    if not sent and b"Type APPROVE to confirm:" in data:
        os.write(fd, b"APPROVE\n")
        sent = True
else:
    os.kill(pid, 15)
_, status = os.waitpid(pid, 0)
sys.stdout.buffer.write(data)
sys.exit(0 if status == 0 and b"Approved. State: ready" in data else 1)
PTY
# Match installations that have registered the FORCE source checkout as a
# separate project. The sandbox must still allow the per-run plan tools.
node --no-warnings --input-type=module - "$install_dir" <<'REGISTER'
import { pathToFileURL } from "node:url";
const root = process.argv[2];
const { openRegistry } = await import(pathToFileURL(root + "/src/core/registry.ts"));
const { projectId } = await import(pathToFileURL(root + "/src/core/paths.ts"));
const reg = openRegistry();
try {
  reg.upsertProject({ id: projectId(root), name: "FORCE source checkout", path: root });
} finally {
  reg.close();
}
REGISTER
if [ "$orch" = codex ]; then
  "$install_dir/bin/force" agents.md
else
  "$install_dir/bin/force" claude.md
fi
"$install_dir/bin/force" "$orch"
"$install_dir/bin/force" status --json
test "$before" = "$(shasum -a 256 dream_build.md)"
node --test greeting.test.mjs
