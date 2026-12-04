# Hangul Docs (HWP · HWPX)

한글 문서(HWP·HWPX)를 읽고, 만들고, 양식을 채우고, 변환하는 무료 Elanous 플러그인.

Korean public bodies and many Korean companies send and accept documents only as HWP or HWPX. Agents that can
only read and write Markdown, Word or PDF cannot take part in that work. This plugin gives an agent four abilities:

| Ability | Command | Node kind |
|---|---|---|
| Read .hwp / .hwpx → Markdown, every table as JSON cells and CSV | `read` | `hangul-docs:read` |
| Create .hwpx or .hwp from Markdown (or JSON) in Korean official layouts (보고서 · 기안문 · 계획서 · 개조식 · 보도자료 …) | `create` | `hangul-docs:create` |
| Fill an existing form (label cells, 누름틀 click-here fields, `{{placeholders}}`) keeping its formatting | `fields`, `fill` | `hangul-docs:fill` |
| Convert HWP 5 → HWPX (layout kept) and HWPX → HWP | `convert` | `hangul-docs:convert` |

The skill `hangul-docs` (`skills/hangul-내부 문서 `SKILL``) tells an agent when and how to use each one.

## How it works

`scripts/hangul.mjs` is a small command wrapper with a JSON result on one line. The document engine is the open-source
[kordoc](https://github.com/chrisryugj/kordoc) library (MIT), installed from npm at a pinned version into
`~/.cache/elanous/hangul-docs/` the first time a command runs (about 70 MB, ~10 s; needs `node` ≥ 20 and `npm`).
Writing binary `.hwp` additionally installs [`@rhwp/core`](https://github.com/edwardkim/rhwp) (MIT, WASM).
Nothing is downloaded when OCR would be needed: OCR is always off. See [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

```sh
node scripts/hangul.mjs deps --hwp                                   # optional: install ahead of time
node scripts/hangul.mjs read 제안요청서.hwp --out-dir out             # out/제안요청서.md, tables CSV/JSON, images
node scripts/hangul.mjs create plan.md -o 계획.hwpx --preset plan
node scripts/hangul.mjs fields 신청서.hwpx
node scripts/hangul.mjs fill 신청서.hwpx --fields values.json -o 신청서-작성.hwpx
node scripts/hangul.mjs convert 옛문서.hwp -o 옛문서.hwpx
```

Outputs never overwrite an existing file or the input. Environment: `HANGUL_DOCS_DEPS_DIR` (cache folder),
`HANGUL_DOCS_NO_INSTALL=1` (fail instead of installing — for offline machines with a pre-filled cache).

## Verification

`bun test packs/hangul-docs/test/hangul.test.ts` runs the offline checks (JSON usage errors, a missing dependency
reported with exit code 2 and nothing installed). `HANGUL_DOCS_LIVE=1 bun test …` adds the end-to-end checks, which
install the pinned packages from npm: Markdown → HWPX and → HWP with a table read back cell-for-cell, all
presets, JSON input, form fields and filling (HWPX and HWP forms, value formats, ambiguous-label refusal, no-match
failure without output), HWP ⇄ HWPX conversion, no-overwrite rules and mislabelled extensions. With
`HANGUL_DOCS_SAMPLES_DIR` it also reads real public government documents and checks that HWP → HWPX conversion keeps
every table; the files used are listed in [test/SAMPLES.md](test/SAMPLES.md).

Limits: the layout is produced by kordoc, not by Hancom Office. Tables, text and structure are verified by reading the
files back; visual appearance in 한글 itself was not checked in this build. Open a document in 한글 once before
submitting it. Headings written to binary HWP come back as plain paragraphs (the text is kept).
