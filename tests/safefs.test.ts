import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  PathEscapeError,
  listEscapingSymlinks,
  readFileInside,
  realRoot,
  removeSymlink,
  resolveInside,
  writeFileInside,
} from "../src/core/safefs.ts";

function tempRoot(): { root: string; cleanup: () => void } {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "force-safefs-")));
  return { root, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

test("realRoot returns the realpath and rejects a non-directory", () => {
  const { root, cleanup } = tempRoot();
  try {
    assert.equal(realRoot(root), root);
    const file = join(root, "a.txt");
    writeFileSync(file, "x");
    assert.throws(() => realRoot(file));
  } finally {
    cleanup();
  }
});

test("resolveInside accepts paths inside the root", () => {
  const { root, cleanup } = tempRoot();
  try {
    assert.equal(resolveInside(root, "."), root);
    assert.equal(resolveInside(root, "a/b.txt"), join(root, "a/b.txt"));
  } finally {
    cleanup();
  }
});

test("resolveInside rejects traversal and absolute paths", () => {
  const { root, cleanup } = tempRoot();
  try {
    assert.throws(() => resolveInside(root, "../x"), PathEscapeError);
    assert.throws(() => resolveInside(root, "/etc/passwd"), PathEscapeError);
    assert.throws(() => resolveInside(root, "a/../../x"), PathEscapeError);
    assert.throws(() => resolveInside(root, "a\0b"), PathEscapeError);
  } finally {
    cleanup();
  }
});

test("resolveInside rejects a symlinked parent even when the link points inside", () => {
  const { root, cleanup } = tempRoot();
  try {
    mkdirSync(join(root, "real"));
    writeFileSync(join(root, "real", "file"), "hi");
    symlinkSync(join(root, "real"), join(root, "sub"));
    assert.throws(() => resolveInside(root, "sub/file"), PathEscapeError);
    assert.throws(() => readFileInside(root, "sub/file"), PathEscapeError);
  } finally {
    cleanup();
  }
});

test("resolveInside rejects a symlinked parent pointing outside the root", () => {
  const { root, cleanup } = tempRoot();
  try {
    symlinkSync(tmpdir(), join(root, "sub"));
    assert.throws(() => resolveInside(root, "sub/file"), PathEscapeError);
  } finally {
    cleanup();
  }
});

test("readFileInside reads a regular file and returns null when absent", () => {
  const { root, cleanup } = tempRoot();
  try {
    writeFileSync(join(root, "a.txt"), "hello");
    assert.equal(readFileInside(root, "a.txt"), "hello");
    assert.equal(readFileInside(root, "missing.txt"), null);
  } finally {
    cleanup();
  }
});

test("readFileInside caps the read at maxBytes", () => {
  const { root, cleanup } = tempRoot();
  try {
    writeFileSync(join(root, "a.txt"), "0123456789");
    assert.equal(readFileInside(root, "a.txt", 3), "012");
  } finally {
    cleanup();
  }
});

test("readFileInside refuses a symlink and an escape through one", () => {
  const { root, cleanup } = tempRoot();
  try {
    writeFileSync(join(root, "target.txt"), "secret");
    symlinkSync(join(root, "target.txt"), join(root, "link.txt"));
    assert.throws(() => readFileInside(root, "link.txt"), PathEscapeError);
    assert.throws(() => readFileInside(root, "link.txt/child"), PathEscapeError);

    symlinkSync("/etc", join(root, "etc"));
    assert.throws(() => readFileInside(root, "etc/passwd"), PathEscapeError);
  } finally {
    cleanup();
  }
});

test("readFileInside returns null for a FIFO", () => {
  const { root, cleanup } = tempRoot();
  try {
    const fifo = join(root, "pipe");
    execFileSync("mkfifo", [fifo]);
    assert.equal(readFileInside(root, "pipe"), null);
  } finally {
    cleanup();
  }
});

test("writeFileInside writes and creates parent directories", () => {
  const { root, cleanup } = tempRoot();
  try {
    writeFileInside(root, "deep/dir/a.txt", "data", 0o600);
    assert.equal(readFileSync(join(root, "deep/dir/a.txt"), "utf8"), "data");
    assert.equal(lstatSync(join(root, "deep/dir/a.txt")).mode & 0o777, 0o600);
  } finally {
    cleanup();
  }
});

test("writeFileInside refuses a symlink target and an escaping parent", () => {
  const { root, cleanup } = tempRoot();
  try {
    writeFileSync(join(root, "target.txt"), "orig");
    symlinkSync(join(root, "target.txt"), join(root, "link.txt"));
    assert.throws(() => writeFileInside(root, "link.txt", "new"), PathEscapeError);
    assert.equal(readFileSync(join(root, "target.txt"), "utf8"), "orig");

    symlinkSync(tmpdir(), join(root, "outside"));
    assert.throws(() => writeFileInside(root, "outside/x.txt", "new"), PathEscapeError);
  } finally {
    cleanup();
  }
});

test("listEscapingSymlinks reports absolute and outside-relative links only", () => {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "force-safefs-list-")));
  const root = join(base, "repo");
  try {
    mkdirSync(root);
    mkdirSync(join(base, "outside"));
    writeFileSync(join(root, "b.txt"), "b");
    symlinkSync(join(root, "b.txt"), join(root, "a.txt")); // absolute, inside: still "escaping"
    symlinkSync("b.txt", join(root, "rel.txt")); // relative, inside: not escaping
    symlinkSync("/etc", join(root, "abs")); // absolute
    symlinkSync(join(base, "outside"), join(root, "esc")); // relative outside
    mkdirSync(join(root, ".git"));
    symlinkSync("/etc", join(root, ".git", "skipped"));
    mkdirSync(join(root, "node_modules"));
    symlinkSync("/etc", join(root, "node_modules", "skipped"));

    const found = listEscapingSymlinks(root).sort((x, y) => x.path.localeCompare(y.path));
    assert.deepEqual(found, [
      { path: "a.txt", target: join(root, "b.txt") },
      { path: "abs", target: "/etc" },
      { path: "esc", target: join(base, "outside") },
    ]);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test("removeSymlink unlinks only the link, leaving the target", () => {
  const { root, cleanup } = tempRoot();
  try {
    writeFileSync(join(root, "target.txt"), "keep");
    symlinkSync(join(root, "target.txt"), join(root, "link.txt"));
    removeSymlink(root, "link.txt");
    assert.throws(() => lstatSync(join(root, "link.txt")));
    assert.equal(readFileSync(join(root, "target.txt"), "utf8"), "keep");
  } finally {
    cleanup();
  }
});

test("removeSymlink refuses a non-symlink and an escaping path", () => {
  const { root, cleanup } = tempRoot();
  try {
    writeFileSync(join(root, "plain.txt"), "x");
    assert.throws(() => removeSymlink(root, "plain.txt"));
    assert.throws(() => removeSymlink(root, "../x"));
  } finally {
    cleanup();
  }
});
