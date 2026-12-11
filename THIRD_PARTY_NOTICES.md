# Third-party notices

## Distributed in this repository

### Geist font
`dashboard/public/fonts/geist.woff2`. Copyright (c) 2023 Vercel, in
collaboration with basement.studio. SIL Open Font License 1.1; the full text is
in `dashboard/public/fonts/OFL-Geist.txt`.

### shadcn/ui
The primitives in `dashboard/components/ui/` follow shadcn/ui component patterns.

MIT License. Copyright (c) 2023 shadcn

Permission is hereby granted, free of charge, to any person obtaining a copy of
this software and associated documentation files (the "Software"), to deal in the
Software without restriction, including without limitation the rights to use,
copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the
Software, and to permit persons to whom the Software is furnished to do so,
subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS
FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR
COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN
AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION
WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.

## Installed dependencies (not redistributed here)

Package managers fetch these under their own licenses. At the pinned versions
they are mostly MIT, ISC, BSD and Apache-2.0, plus:

| Package | License | Role |
|---|---|---|
| `@img/sharp-libvips-*` | LGPL-3.0-or-later | optional Next.js dependency |
| `lightningcss*` | MPL-2.0 | build tool |
| `caniuse-lite` | CC-BY-4.0 | build-time data |
| `graceful-fs` | BlueOak-1.0.0 | build dependency |

If you distribute a built dashboard or `node_modules`, include the notices those
packages require.
