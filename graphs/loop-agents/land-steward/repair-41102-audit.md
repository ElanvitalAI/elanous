# PR #41102 landing repair disposition

Snapshot: 2026-12-08 09:05 UTC. Inspected fetched `origin/main` and PR `#41102` (`hand-cc-1/schedule-night-chain`) read-only; no checkout or push was performed on the source PR branch. Disposition worktree `hand-agy-4/land-repair-41102-1` starts from fetched `origin/main`.

- Fetched `origin/main`: `84a2044e6d69e9b54b6aebb57f1eb238c4fd4760`
- Fetched PR `#41102` head (`hand-cc-1/schedule-night-chain`): `7dcc873113abab1d55f5cbdbe6457edb6c66b665`
- Merge base: `32bfdf62741ce0263a81c94db804e4239c768ddb`
- GitHub mergeable state: `CONFLICTING` (`mergeStateStatus: DIRTY`)
- Disposition: `repair-required` (not superseded; start merging `origin/main` on the authorized repair branch and resolve `handler-call.ts`)

## Intent comparison vs `origin/main`

**Not superseded (`repair-required`).**

1. `graphs/context/nightly-condense.yaml` on `origin/main` still uses `trigger: { cron: '0 1 * * *' }` and defines neither `loop.emits` nor `triggers.event: { from: memory-lifecycle, on: memory.lifecycle.done }`.
2. `src/self-implement/graph-yaml.ts` (`parseGraphTemplateYaml`) on `origin/main` does not declare or validate `loop.emits`.
3. `graphs/context/docops.yaml`, `graphs/retro/reflection.yaml`, `graphs/retro/weekly.yaml`, `src/notes/daily-reflection-run.ts`, and `src/ux-sim/sim-world/graph/schedule-night-chain.ts` are absent from `origin/main`.
4. `src/graph-runner/runner.ts` and `src/graph-runner/runner-types.ts` on `origin/main` do not publish `loop.emits` events on `done` terminals or propagate `loopEmitChain`.
5. `src/loops/release-window-quiet.ts` and `내부 문서 `GRAPH-SCHEDULER`` mention `night-chain` / `SCHEDULE-NIGHT-CHAIN`, but only as the quiet-window schedule aligner (`night-chain -> 00:30`) and architecture proposal table — they do not implement the event-chained graphs.

## Conflict inventory

Read-only `git merge-tree --write-tree 84a2044e6d69e9b54b6aebb57f1eb238c4fd4760 7dcc873113abab1d55f5cbdbe6457edb6c66b665` exited 1 with **1 unmerged path**:

- **Content conflict**: `src/graph-runner/runner/handler-call.ts`
  - Stage 1 (base): `6cd86baf92d47f8bc522312b44874c248c6ea0de`
  - Stage 2 (`origin/main`): `ee3b623a3925ccfd6d3f43a9ee3783bb477d73bf` (exported `HandlerRecipe` and validated `item.handler`)
  - Stage 3 (PR `#41102` head): `677690ec1d8a5af5a26b663b17151973597abe8c` (added local `HandlerRecipe` and validated `/^[a-z][a-z0-9-]*$/`)
- **Auto-merged paths** requiring post-merge semantic verification:
  - `src/graph-runner/runner-types.ts` (`loopEmitChain`)
  - `src/graph-runner/runner.ts` (`loop.emits` publish & chained dispatch on `done` terminal)

## Next repair action

Proceed with the `origin/main` merge for PR `#41102`, keep `origin/main`'s exported `HandlerRecipe` signature in `src/graph-runner/runner/handler-call.ts` while reconciling handler validation compatibility with `src/graph-runner/runner/handler-call.test.ts`, and verify `src/graph-runner/graph-events.test.ts`, `src/context-bus/nightly-condense.test.ts`, `src/notes/daily-reflection-run.test.ts`, `src/graph-runner/runner/handler-call.test.ts`, `test/rules-contract.test.ts`, and `sim run graph/schedule-night-chain`.
