# elanous-hwp — retired

Replaced by [`hangul-docs`](../hangul-내부 문서 `README`) (Hangul Docs: HWP · HWPX), which reads binary HWP without the
AGPL `pyhwp`, writes HWP as well as HWPX, keeps merged table cells and fills HWP forms.

This folder is a tombstone: `plugin.json` declares `extensions["ai.elanous"].retired.replacedBy`, so
`elanous market publish` removes `elanous-hwp` from the marketplace index (published archives and the publication
history stay, so pinned installs keep resolving) and `elanous plugin add` refuses it with a pointer to the successor.

| Old (elanous-hwp) | New (hangul-docs) |
|---|---|
| skill `hwp-read` | skill `hangul-docs` · `read` |
| skill `hwp-write` | skill `hangul-docs` · `create` |
| skill `hwp-fill` | skill `hangul-docs` · `fields` / `fill` |
| node `elanous-hwp:to-md` | node `hangul-docs:read` |
| node `elanous-hwp:from-md` | node `hangul-docs:create` |
| template `report` / `official-letter` | preset `report` / `official` |
