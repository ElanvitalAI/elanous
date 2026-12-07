# World dependency cut handoff (CHAIN-CUT-UX-SIM-WORLD-6)

Release 0.4.7 · Bounded partial result

## Graph result

The target was to remove `src/ux-sim/world.ts` from the largest strongly connected component (SCC) or shrink that component by at least 20 nodes. The cut shrank it by 7 nodes, 13 short of the threshold. The world remains in the largest SCC. The fake GitHub device left it and its transitive closure fell from 3,958 modules to 3.

| Measurement | Before | After |
| --- | ---: | ---: |
| Largest SCC | 1,486 | 1,479 |
| World in largest SCC | yes | yes |
| World transitive closure | 3,958 | 3,959 |
| Fake GitHub in largest SCC | yes | no |

Baseline was `60a8cfe8f56af4d9682f659fa5bb39957f76b3bf` (verified against GitHub main). Candidate was `b026e9de3b570aa53c3110f721b321a0093e8ab2`. In each revision run:

```sh
bun scripts/land/tsc-radius.ts graph --why src/ux-sim/world.ts
bun scripts/land/tsc-radius.ts graph --why src/ux-sim/fake-gh.ts
```

The bounded cut follows the leaf extraction proposed by the [R2 radius plan](https://github.com/joosung80/elanous-agent/commit/94b862e47a). It removes the type edge from `fake-gh.ts` to `landed-but-yellow.ts` while keeping the latter's public type exports. The measurement includes the world contract already on main and this cut. The GitHub remote-call and push-timeout sibling scenes were on separate branches at measurement time.

The graph summaries below are in baseline, candidate order.

```text
TSC_GRAPH files=9318 edges=36463 buildMs=3190 closureMs=51 sccs=7685 largestScc=1486 closure p50=76 p75=3959 mean=1665 p90=3961 max=6000
TSC_GRAPH files=9319 edges=36464 buildMs=2692 closureMs=57 sccs=7693 largestScc=1479 closure p50=75 p75=3960 mean=1659 p90=3962 max=6001
```

## Verification

- `bun test src/ux-sim/fake-gh-chain-cut.test.ts src/ux-sim/world-contract.test.ts src/release-loop/landed-but-yellow.test.ts` passed 37 tests. The new edge test failed before the import was redirected.
- `bun test src/ux-sim/fake-gh.test.ts -t 'SIM-FAKE-GITHUB|landed'` passed 6 tests, including local Git push and release fetch behavior.
- `bun scripts/land/tsc-radius.ts check --main "$(git rev-parse origin/main)" --head "$(git rev-parse HEAD)" --src "$PWD"` passed with zero new diagnostics. The plan saw four changed TypeScript files and selected the full program because reverse import resolution could not resolve the existing `companion-vault-boundary.facts.yaml` import. The verdict compared the candidate against the cached main diagnostics. The default remote self gate could not reach its worker.
- `bun test scripts/ratchets/always-ratchets.test.ts test/rules-contract.test.ts` passed 178 tests.
- The broader world and fake-GitHub run reported 99 passes, 3 skips and 4 failures. The same four failures reproduced on the baseline with the same error signatures (two HQ move subprocess failures and two green-sweep repository readability failures).

## Remaining-edge follow-ups

These are the candidate's direct imports from `src/ux-sim/world.ts` into the largest SCC. Each slice should verify the listed behavior and rerun the graph before planning the next slice.

| Remaining import targets | Bounded follow-up |
| --- | --- |
| `src/ux-sim/world-schema.ts`, `src/ux-sim/device-fidelity.ts`, `src/ux-sim/sim-coverage.ts` | Trace the return paths through validation, catalog lookup, and coverage. Move shared schema contracts and coverage payloads to leaves where the return path is type-only. Verify schema rejection and coverage receipts. |
| `src/llm.ts`, `src/ux-sim/fake-llm.ts` | Trace the two LLM edges together. Give world bootstrap a narrow fake-provider binding at the composition boundary. Verify fake-only routing and explicit real-target isolation. |
| `src/ux-sim/fake-kubectl.ts`, `src/ux-sim/fake-fleet.ts`, `src/ux-sim/fake-ps.ts` | Audit shared infrastructure types for leaf extraction and move runtime wiring to the device composition boundary. Verify fake fleet, process, and Kubernetes isolation. |
| `src/ux-sim/event-monkey.ts`, `src/ux-sim/world-chaos-runtime.ts`, `src/ux-sim/world-host-chaos.ts`, `src/ux-sim/multi-actor-world.ts` | Break the chaos and multi-actor return paths through narrow device interfaces. Replay event ordering, host loss, and actor ledger scenarios. |
| `src/self-implement/run-ledger.ts`, `scripts/release-loop/release-readiness.ts`, `scripts/release-loop/pwa-formal-update.ts` | Isolate release device wiring from world bootstrap. Verify ledger isolation, dead-run-lock handling, and formal-update outcomes. |
| `src/ux-sim/hq-move-sim.ts`, `src/hq/promote.ts`, `src/ux-sim/chaos-hq-move-world.ts` | Trace HQ move device wiring through the promotion entry point. Put the binding at HQ scenario composition and replay host move and durable task recovery. |
| `src/nexus/apps/app-actions.ts` | Narrow the app-actions binding at scenario composition and replay app-change load scenarios. |
| `src/ux-sim/fault-pod-reuse-residue.ts`, `src/ux-sim/gate-roster-second-pool.ts`, `src/ux-sim/warm-si-reuse-sim.ts`, `src/task-orchestrator/surfaces/self-implement-pod.ts` | Separate Pod contracts and runtime adapters from world bootstrap. Verify residue cleanup, second-pool routing, and warm reuse before remeasuring. |
