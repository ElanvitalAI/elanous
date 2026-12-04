# Third-party notices — hangul-docs

The pack's own files (`scripts/hangul.mjs`, `skills/`, `nodes/`, `test/`, this text) were written for Elanous and are
licensed under Apache-2.0 like the rest of the Elanous plugin marketplace.

**No third-party code is copied into this pack.** On first use, `scripts/hangul.mjs` runs `npm install` for the exact
versions below into a per-user cache folder (`~/.cache/elanous/hangul-docs/kordoc-<version>/`, or `HANGUL_DOCS_DEPS_DIR`),
with optional dependencies and install scripts disabled, and imports them from there. Each package keeps its own
`LICENSE`/`NOTICE` files in that folder. Upgrading a version means a new review of these notices and a new pack version.

| Package | Version | License | Source | Used for |
|---|---|---|---|---|
| `kordoc` | 4.25.41 (pinned) | MIT | <https://github.com/chrisryugj/kordoc> | All reading (HWP 3/5, HWPX), Markdown → HWPX generation, form filling, HWP → HWPX conversion |
| `@rhwp/core` | 0.9.1 (pinned, installed only when a `.hwp` file is written) | MIT | <https://github.com/edwardkim/rhwp> | HWPX → binary HWP 5 (WASM), called by kordoc |

License files were checked on 2026-12-04 from the repositories (`LICENSE` at the default branch) and from the npm
packages installed at the versions above.

## kordoc — MIT

```
MIT License

Copyright (c) 2026 chrisryugj

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

kordoc's own `NOTICE` (shipped in the npm package) credits work it includes or derives from, among them
OpenDataLoader PDF (Apache-2.0, Hancom, Inc.), hml-equation-parser (Apache-2.0), PDF.js (Apache-2.0), hayro (Apache-2.0),
cfb (Apache-2.0, SheetJS), JSZip (used under MIT), rhwp (MIT — including the standard government 기안문 form assets) and
Pix2Text formula models. The formula-OCR and text-OCR models are downloaded by kordoc only when OCR is requested;
this pack always calls kordoc with OCR off and never downloads them.

## @rhwp/core — MIT

```
MIT License

Copyright (c) 2025-2026 Edward Kim

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

`@rhwp/core` ships `notices/THIRD_PARTY_LICENSES.md` for the Rust crates compiled into its WASM.

## Transitive npm dependencies (installed with kordoc 4.25.41, optional dependencies omitted)

119 packages at install time: 99 MIT; Apache-2.0: `cfb`, `adler-32`, `crc-32`; ISC: `inherits`, `isexe`, `once`,
`setprototypeof`, `which`, `wrappy`, `zod-to-json-schema`; BSD-2-Clause: `entities`, `json-schema-typed`;
BSD-3-Clause: `fast-uri`, `qs`; Python-2.0: `argparse`; `(MIT AND Zlib)`: `pako`; `(MIT OR GPL-3.0-or-later)`: `jszip`
(used under MIT). Each keeps its license file inside the cache folder.

## Candidates reviewed and not used

| Project | License (checked 2026-12-04) | Decision |
|---|---|---|
| `edwardkim/rhwp` | MIT | Used indirectly through `@rhwp/core`, for writing binary HWP |
| `reallygood83/hwpx-cli` | Apache-2.0 | Not needed — kordoc covers HWPX reading and writing; not on npm |
| `ubermensch1218/hwpx-ts` | Custom **non-commercial** license (GitHub reports NOASSERTION) | Not used; no code or text taken |
| `Canine89/hwpxskill` | No license file (all rights reserved) | Not used; no code or text taken |
