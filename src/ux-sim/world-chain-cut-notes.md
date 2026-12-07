# CHAIN-CUT-UX-SIM-WORLD-R2-1 — baseline

## Situation: measured graph

Baseline commit: `8018f0ac5f07fb39e2f1815e4c7cc42bf6fd72c1` (worktree clean before this report). Commands were run from the repository root, without changing implementation files. Times are one observation, not stable baselines.

`bun scripts/land/tsc-radius.ts graph` (exit 0):

```text
TSC_GRAPH files=8772 edges=34015 buildMs=4942 closureMs=218 sccs=7264 largestScc=1367 closure p50=73 p75=3718 mean=1528 p90=3721 max=5717
```

`bun scripts/land/tsc-radius.ts graph --why src/ux-sim/world.ts` (exit 0; relevant verbatim lines):

```text
TSC_GRAPH files=8772 edges=34015 buildMs=5699 closureMs=241 sccs=7264 largestScc=1367 closure p50=73 p75=3718 mean=1528 p90=3721 max=5717
TSC_WHY src/ux-sim/world.ts closure=3718 inLargestScc=true fanIn=14 fanOut=48
TSC_WHY_EDGE src/ux-sim/world.ts → src/ux-sim/fake-llm.ts closure=3718 inLargestScc=true
TSC_WHY_EDGE src/ux-sim/world.ts → src/llm.ts closure=3718 inLargestScc=true
TSC_WHY_EDGE src/ux-sim/world.ts → src/ux-sim/real-target-sandbox.ts closure=3718 inLargestScc=true
TSC_WHY_EDGE src/ux-sim/world.ts → src/ux-sim/scenario-target.ts closure=1 inLargestScc=false
```

The reported largest SCC contains world.ts and 1,366 other files; its forward closure has 3,718 files. `--why` lists direct outgoing dependencies, not complete paths back to world.ts. Its 48 edges include other same-SCC paths, so the selected direct cycle below is not the only possible route into that SCC. The figures are for this graph tool's model, including type and literal dynamic imports, not a claim about eager runtime imports.

## Complication: a concrete backedge

Source inspection explains one closed path whose forward edge is in `--why`:

```text
src/ux-sim/world.ts → src/ux-sim/real-target-sandbox.ts → src/ux-sim/world.ts
```

- `world.ts:185–208`: `createWorldRegressionTargetRunner` takes `SuiteCase`, returns `SuiteReceipt`, and dynamically imports `./real-target-sandbox.js` at line 207 for the real target. The graph nevertheless records that literal dynamic import as a forward dependency.
- `real-target-sandbox.ts:6` imports `SuiteCase` and `SuiteReceipt` **as types** from `./world.js`; `runRealTargetSandbox` consumes the case and returns the receipt. This type edge closes the graph cycle, but is erased at runtime.
- `world.ts:172–184` defines both structural interfaces. `world.ts:35,869–880` also references `src/llm.ts` (`getProvider`, `LLMMessage`, `LLMProvider`); `fake-llm.ts:8` imports types from `llm.ts`, and `llm.ts:20` imports fake-llm values. These are additional dependencies, not proof that cutting the sandbox cycle removes world from the largest SCC.

## Question and narrow proposal (not implemented)

Can the sandbox consume the small regression contract without depending on the whole world runner? In a later cell, place the exact `SuiteCase` and `SuiteReceipt` definitions in a lightweight shared type-only contract module; import those types in `real-target-sandbox.ts`, and import/re-export them from `world.ts` to preserve existing type consumers. The intended directions are `world.ts → contract ← real-target-sandbox.ts`, while `world.ts → real-target-sandbox.ts` remains the existing late-bound runtime call. The specific edge to remove is `real-target-sandbox.ts → world.ts` (type import), not the sandbox behavior or world/LLM provider behavior. Preserve all fields, readonly modifiers, and return values.

This breaks the identified two-edge cycle in the graph model if no new contract dependency points back to world. It does **not** establish that the 1,367-file SCC shrinks: other world edges and indirect return paths remain. No code refactor, SCC-after measurement, or runtime-effect verification was performed here; a later implementation must rerun both graph commands and focused behavioral tests.

## Report verification

The SimKit scene `src/ux-sim/sim-world/ux-sim/chain-cut-world-baseline.ts` executes the real `graph --why` for both files and checks literal edge names and largest-SCC membership; its pack and green expectation are under `src/ux-sim/worlds/{packs,expect}/ux-sim/chain-cut-world-baseline.*`. The earlier graph output above records the baseline; counts may change as the repository evolves. The scene checks this particular cycle, not that its removal reduces the SCC.

- `bun bin/elanous.mjs --test sim run ux-sim/CHAIN-CUT-WORLD-BASELINE --seeds 1 --engine legacy`: `PASS CHAIN-CUT-WORLD-BASELINE seed 1 legacy=pass 12348ms` (green 1/1). The runner reported sandbox-unavailable and ran inline without the OS network wall.
- `bun test src/ux-sim/sim-world/ux-sim/chain-cut-world-baseline.test.ts`: `1 pass`, `0 fail` (1 test).
- Mutation: temporarily changed the expected sandbox backedge target to `src/ux-sim/missing-world.ts`; the same focused test failed with `error: expect(received).toEqual(expected)` and `"diff": "missing SCC edge: TSC_WHY_EDGE src/ux-sim/real-target-sandbox.ts → src/ux-sim/missing-world.ts"` (0 pass, 1 fail). Restored the literal and reran successfully.
- `bun bin/elanous.mjs --test self typecheck`: `변경 파일 타입 검사 통과 (2개 파일 검사·baseline 무시·스코프: git diff HEAD ⊕ untracked — 커밋된 변경은 «안 본다»)`.
- Preservation: no modifications to `src/ux-sim/world.ts` or `src/llm.ts`; this is a baseline only, not the later cut implementation.
