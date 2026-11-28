# dream_build.md — wordstat

**Status:** APPROVED (by e2e harness, 2026-11-28)
**Repo:** disposable e2e repository

## 1. Vision
`wordstat` is a tiny Node.js command-line tool that reports word statistics for a text file. It exists to exercise FORCE's autonomous multi-phase build.

## 2. Objectives
- 3 phases built by isolated DeepSeek workers.
- ≥ 12 automated tests, run by the orchestrator.
- Zero runtime dependencies.

## 3. Functional requirements
| ID | Requirement |
|---|---|
| FR-1 | `node src/cli.js count <file>` prints `<words> words, <lines> lines, <chars> chars` |
| FR-2 | `node src/cli.js top <file> [n]` prints the n (default 3) most frequent lowercase words as `<word> <count>`, ties broken alphabetically |
| FR-3 | A missing file prints `File not found: <file>` to stderr and exits 1 |
| FR-4 | Words are maximal runs of `[a-z0-9']` after lowercasing |

## 4. Non-functional requirements
| ID | Requirement |
|---|---|
| NFR-1 | Node ≥ 22, ES modules, standard library only |

## 5. Technology stack
Node.js 22, `node:test`. No other dependencies.

## 6. System architecture
`src/words.js` (tokenize, count, top) ← `src/cli.js` (argument parsing, file IO, output).

## 7. Component responsibilities
| Component | File(s) | Responsibility |
|---|---|---|
| words | src/words.js | pure functions tokenize/count/top |
| cli | src/cli.js | commands, errors, exit codes |
| tests | test/*.test.js | node:test suites |

## 8. Security architecture
- Reads only the file path given; no network; no subprocesses.

## 12. Development phases
| Phase | Goal | Exit criteria |
|---|---|---|
| P1 | package.json + src/words.js with tests | words tests pass |
| P2 | src/cli.js count + errors with tests | cli tests pass |
| P3 | top command with tests | full suite ≥ 12 tests pass |

## 14. Acceptance criteria
| ID | Given / When / Then | Verified by |
|---|---|---|
| AC-1 | file "a b\nb" → `count` → `3 words, 2 lines, 5 chars` | test/cli.test.js |
| AC-2 | file "b a b c a b" → `top f 2` → `b 3` then `a 2` | test/cli.test.js |
| AC-3 | missing file → stderr `File not found: x`, exit 1 | test/cli.test.js |
| AC-4 | `npm test` → ≥ 12 tests, 0 failures | npm test |

## 15. Testing requirements
Test command: `npm test` (runs `node --test test/`).

## 16. Quality gates (every phase)
- Phase tests and the full suite pass when run by the orchestrator.

## 18. Explicitly prohibited
- Dependencies, network access, features not listed.
