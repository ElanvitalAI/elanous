# World dependency baseline and cut plan (CHAIN-CUT-UX-SIM-WORLD-R2-1)

## Baseline graph

Measured at `origin/main` commit `f0779821d8776f84e8240c6a47c943a86b311de6`.

```sh
bun scripts/land/tsc-radius.ts graph
bun scripts/land/tsc-radius.ts graph --why src/ux-sim/world.ts
```

Selected output from the two commands:

```text
TSC_GRAPH files=9289 edges=36385 buildMs=1449 closureMs=50 sccs=7656 largestScc=1486 closure p50=76 p75=3957 mean=1662 p90=3959 max=5995
TSC_WHY src/ux-sim/world.ts closure=3956 inLargestScc=true fanIn=16 fanOut=49
TSC_WHY_EDGE src/ux-sim/world.ts → src/ux-sim/fake-gh.ts closure=3956 inLargestScc=true
TSC_WHY_EDGE src/ux-sim/world.ts → src/llm.ts closure=3956 inLargestScc=true
TSC_WHY_EDGE src/ux-sim/world.ts → src/ux-sim/world-schema.ts closure=3956 inLargestScc=true
TSC_WHY_EDGE src/ux-sim/world.ts → src/ux-sim/world-contract.ts closure=1 inLargestScc=false
```

## Dependency cycle

The return path from `fake-gh.ts` follows the same tracked-file graph used
by `graph --why`. Its first edge is a type import, which the land graph counts.

```text
src/ux-sim/world.ts
→ src/ux-sim/fake-gh.ts
→ src/release-loop/landed-but-yellow.ts
→ src/release-loop/checklist.ts
→ src/release-loop/checklist-evidence-run.ts
→ src/self-implement/gate-remote.ts
→ src/guardian-agent/live.ts
→ src/ops-dashboard/current-version.ts
→ src/release-loop/working-version.ts
→ src/loops/throughput-controller-live.ts
→ src/judge-butler/body.ts
→ src/kit/requirement-judge/sim-evidence.ts
→ src/ux-sim/sim-world/kernel.ts
→ src/ux-sim/world.ts
```

## Proposed cut

```text
Cut edge: src/ux-sim/fake-gh.ts → src/release-loop/landed-but-yellow.ts
CUT_TRIAL largestScc=1479 worldScc=1479 fakeGhScc=1
```

Move `MergedPrRunner` and `MergedPrRunResult` to an import-free
`src/release-loop/merged-pr-runner-contract.ts`. Re-export both types from
`landed-but-yellow.ts` for existing consumers and repoint the type import in
`fake-gh.ts`. The signatures and fake runner behavior carry over as written.

The trial removes one edge in memory. It estimates a seven-file reduction in
the largest SCC and drops the fake GitHub closure from 3,956 files to two.
The world still reaches 3,956 files through its remaining paths, including
`llm.ts`, so world closure is a separate success measure.

To reproduce the trial, run this from the baseline checkout:

```sh
bun -e '
import { landGraph } from "./scripts/land/tsc-radius";
import { loadTscRadiusPolicy } from "./src/kit/tsc-radius/live";
import { buildGraph, sccOf } from "./src/kit/tsc-radius/graph";

const graph = landGraph(process.cwd(), loadTscRadiusPolicy());
const from = "src/ux-sim/fake-gh.ts";
const to = "src/release-loop/landed-but-yellow.ts";
const trial = buildGraph(graph.files, file =>
  Array.from(graph.out[graph.index.get(file)], index => graph.files[index])
    .filter(target => file !== from || target !== to));
const scc = sccOf(trial);
const size = file => scc.size[scc.comp[trial.index.get(file)]];
console.log(`CUT_TRIAL largestScc=${Math.max(...scc.size)} worldScc=${size("src/ux-sim/world.ts")} fakeGhScc=${size(from)}`);
'
```

For the follow-up extraction, stage the new leaf before rerunning both graph
commands so the graph includes it. Confirm that `fake-gh.ts` leaves the
largest SCC and run the existing fake GitHub and release checklist tests.
If the SCC membership persists, trace the remaining return path before
expanding the cut.
