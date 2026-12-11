# Contributing

1. Install as described in the README.
2. Before opening a pull request, run:
   ```bash
   pnpm typecheck
   (cd dashboard && corepack pnpm@9.15.9 typecheck && corepack pnpm@9.15.9 build)
   pnpm test
   ```
3. Use Conventional Commits and keep each commit to one change, with its tests.
4. Never commit credentials, agent transcripts, logs or databases. Tests must use
   invented values and temporary directories.

Tests use fake agent binaries and spend no provider quota. Scripts under
`tests/live/` call real services; read them before running.

Contributions are accepted under the Apache License 2.0.
