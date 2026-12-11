# Third-party notices

## Bundled into the built dashboard

No third-party source or asset is committed to this repository. Building the
dashboard copies these into `dashboard/out/`:

| Package | License | Copyright |
|---|---|---|
| `@fontsource/ibm-plex-sans` (IBM Plex Sans) | SIL OFL 1.1 | 2019 IBM Corp. |
| `@fontsource/jetbrains-mono` (JetBrains Mono) | SIL OFL 1.1 | 2020 The JetBrains Mono Project Authors |
| `lucide-react` | ISC | Lucide Contributors |
| `next`, `react`, `react-dom` | MIT | Vercel, Inc.; Meta Platforms, Inc. |

Each package ships its full license text in `node_modules/`.

## Installed dependencies (not redistributed here)

Package managers fetch these under their own licenses. At the pinned versions
they are mostly MIT, ISC, BSD and Apache-2.0, plus:

| Package | License | Role |
|---|---|---|
| `@img/sharp-libvips-*` | LGPL-3.0-or-later | optional Next.js dependency |
| `caniuse-lite` | CC-BY-4.0 | build-time data |

If you distribute a built dashboard or `node_modules`, include the notices those
packages require.
