# REVIEW-FIX-43897-2 — corrected focused test paths: validation record

Validated on branch `hand06/review-fix-43897-2-validation` at `456a1e8ee55609b6189dc7835150f56d74fb3773` (== `origin/main` at validation time), 2026-12-08.

## Repository-runner command (exact, successful)

```
bun test src/task-agent/train-landing.test.ts src/kit/train-stall/train-stall.test.ts
```

## Captured results (combined)

```
bun test v1.4.2 (744846f84)

 12 pass
 0 fail
 44 expect() calls
Ran 12 tests across 2 files. [317.00ms]
```

## Captured results (per file)

| file | command | result |
|---|---|---|
| `src/task-agent/train-landing.test.ts` | `bun test src/task-agent/train-landing.test.ts` | 2 pass · 0 fail · 8 expect() · 116ms |
| `src/kit/train-stall/train-stall.test.ts` | `bun test src/kit/train-stall/train-stall.test.ts` | 10 pass · 0 fail · 36 expect() · 154ms |

Per-file counts sum to the combined run (12 pass / 44 expect), confirming the same tree passes both focused paths individually and together.

## Injected dependencies only — no real train kickstarted or restarted

- `src/task-agent/train-landing.test.ts` imports only `bun:test` and the pure `./train-landing.js` module; it exercises ledger parsing / landing verification over in-memory fixture strings (`SHA`, tab-separated `HEADER`/`ROW` constants).
- `src/kit/train-stall/train-stall.test.ts` imports `bun:test`, `node:fs` (`mkdtempSync` — isolated temp dirs), `./train-stall.js` (`recoverStalledTrain`, type `StallInput`) and `./live.js`, and injects a fixed clock (`NOW = new Date('2026-12-07T13:40:00Z')`), a fixed 20-minute window, and temp-dir paths; no process is spawned.
- A token scan of both test files finds no `spawn`, `exec`, `http`, or `fetch` usage — the runs cannot kickstart or restart a real train. Output and state stay inside per-test temp dirs.

## Obsolete path replaced

The obsolete reference `src/loop-agent/bodies/train-stall.test.ts` does not exist on `origin/main` (`git show` → path not found). This record, mirrored in the PR test instructions, replaces that reference with the two corrected focused paths above.
