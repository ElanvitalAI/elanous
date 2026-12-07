# CHAIN-CUT-MAIL-QUEUE-KIND-4 evidence report

Release 0.4.7
Outcome: bounded partial result

The largest SCC has 1,486 files before and after the runtime patch. The reduction is 0 against the target of 18, and `mail-queue-kind.ts` remains inside the largest SCC. The patch defers runtime loads. The land typecheck graph still counts type imports and literal call-time loads, including `require()`.

## Measurement scope and replay

- Baseline: `92f08a0da6f4dd91cf55d63617d7c90dcf4fde90` (fetched `origin/main`), which includes the leaf contract from PR #42671.
- Candidate: the same baseline plus the two-file runtime patch from PR #43516, head `eac82552d47beafb00adf9465645982927672b68`. The sibling scene PRs #43493, #43497 and #43514 are separate verification changes.
- In a disposable checkout at the baseline, run `bun scripts/land/tsc-radius.ts graph --why src/loop-agent/v3/mail-queue-kind.ts`. Apply the scoped patch and rerun the same graph command.

```sh
git diff 49a0fcd8f6b87820f7ab8a81be4efcdfce0a0d10 eac82552d47beafb00adf9465645982927672b68 -- src/loop-agent/v3/mail-queue-kind.ts src/loop-agent/v3/mail-queue-kind.test.ts | git apply --index
```

## Baseline graph

```text
TSC_GRAPH files=9311 edges=36442 buildMs=5587 closureMs=51 sccs=7678 largestScc=1486 closure p50=76 p75=3959 mean=1664 p90=3961 max=6000
TSC_WHY src/loop-agent/v3/mail-queue-kind.ts closure=3958 inLargestScc=true fanIn=10 fanOut=29
```

## Candidate graph

The lines below retain every direct import into the largest SCC.

```text
TSC_GRAPH files=9311 edges=36442 buildMs=5424 closureMs=108 sccs=7678 largestScc=1486 closure p50=76 p75=3959 mean=1664 p90=3961 max=6000
TSC_WHY src/loop-agent/v3/mail-queue-kind.ts closure=3958 inLargestScc=true fanIn=10 fanOut=29
TSC_WHY_EDGE src/loop-agent/v3/mail-queue-kind.ts → src/loop-agent/runtime.ts closure=3958 inLargestScc=true
TSC_WHY_EDGE src/loop-agent/v3/mail-queue-kind.ts → src/kit/mail-route/steward-mail.ts closure=3958 inLargestScc=true
TSC_WHY_EDGE src/loop-agent/v3/mail-queue-kind.ts → src/loop-agent/memory.ts closure=3958 inLargestScc=true
TSC_WHY_EDGE src/loop-agent/v3/mail-queue-kind.ts → src/steward/space/writer-resolver.ts closure=3958 inLargestScc=true
TSC_WHY_EDGE src/loop-agent/v3/mail-queue-kind.ts → src/kit/jev-decide/index.ts closure=3958 inLargestScc=true
TSC_WHY_EDGE src/loop-agent/v3/mail-queue-kind.ts → src/kit/mail-route/block-answer-live.ts closure=3958 inLargestScc=true
TSC_WHY_EDGE src/loop-agent/v3/mail-queue-kind.ts → src/kit/mail-route/steward-mail-shadow.ts closure=3958 inLargestScc=true
TSC_WHY_EDGE src/loop-agent/v3/mail-queue-kind.ts → src/kit/mail-route/steward-queue-reset.ts closure=3958 inLargestScc=true
TSC_WHY_EDGE src/loop-agent/v3/mail-queue-kind.ts → src/steward/space/writer-resolver-live.ts closure=3958 inLargestScc=true
TSC_WHY_EDGE src/loop-agent/v3/mail-queue-kind.ts → src/kit/op-phase/live.ts closure=3958 inLargestScc=true
TSC_WHY_EDGE src/loop-agent/v3/mail-queue-kind.ts → src/kit/decision-bus/index.ts closure=3958 inLargestScc=true
TSC_WHY_EDGE src/loop-agent/v3/mail-queue-kind.ts → src/op-context-bus/crown-digest-approval.ts closure=3958 inLargestScc=true
TSC_WHY_EDGE src/loop-agent/v3/mail-queue-kind.ts → src/op-context-bus/bus.ts closure=3958 inLargestScc=true
TSC_WHY_EDGE src/loop-agent/v3/mail-queue-kind.ts → src/loop-agent/role-llm.ts closure=3958 inLargestScc=true
TSC_WHY_EDGE src/loop-agent/v3/mail-queue-kind.ts → src/loop-agent/v3/smart.ts closure=3958 inLargestScc=true
```

## Focused verification

- Candidate: `bun test src/loop-agent/v3/mail-queue-kind.test.ts src/loop-agent/v3/mail-queue-cap-starve.test.ts src/op-context-bus/crown-digest-queue.integration.test.ts` passed all 7 tests. Coverage includes the fresh-process import boundary, queue and depth reads against an isolated ledger, read-error reporting, bundle-cap starvation, and crown digest publication.
- Evidence: `bun test scripts/land/chain-cut-mail-queue-kind.test.ts` checks the outcome against both graph summaries and matches the follow-up inventory to the candidate edge list. The initial run failed because the report was absent.

## PR handoff

Review this as the permitted partial-result evidence for cell 4. The measured behavior change is in [PR #43516](https://github.com/joosung80/elanous-agent/pull/43516) and the existing contract extraction is in [PR #42671](https://github.com/joosung80/elanous-agent/pull/42671).

The following IDs identify follow-up work in this report.

- **FU-CHAIN-CUT-MAIL-QUEUE-KIND-1** — Extract the runtime and mail classification types used by this body into leaf contracts. Check the measured return paths after each extraction.
- **FU-CHAIN-CUT-MAIL-QUEUE-KIND-2** — Move the listed live adapters behind queue-owned ports. Resolve the real adapters at body composition and rerun the ledger and cap tests before remeasuring.
- **FU-CHAIN-CUT-MAIL-QUEUE-KIND-3** — Trace the return paths through the decision bus, crown digest and judgment adapters. Move their composition out of the queue kind and verify digest publication and decision routing before remeasuring.

| Remaining direct edge target | Follow-up |
| --- | --- |
| `src/loop-agent/runtime.ts` | FU-CHAIN-CUT-MAIL-QUEUE-KIND-1 |
| `src/kit/mail-route/steward-mail.ts` | FU-CHAIN-CUT-MAIL-QUEUE-KIND-1 |
| `src/loop-agent/memory.ts` | FU-CHAIN-CUT-MAIL-QUEUE-KIND-2 |
| `src/steward/space/writer-resolver.ts` | FU-CHAIN-CUT-MAIL-QUEUE-KIND-1 |
| `src/kit/jev-decide/index.ts` | FU-CHAIN-CUT-MAIL-QUEUE-KIND-3 |
| `src/kit/mail-route/block-answer-live.ts` | FU-CHAIN-CUT-MAIL-QUEUE-KIND-2 |
| `src/kit/mail-route/steward-mail-shadow.ts` | FU-CHAIN-CUT-MAIL-QUEUE-KIND-2 |
| `src/kit/mail-route/steward-queue-reset.ts` | FU-CHAIN-CUT-MAIL-QUEUE-KIND-2 |
| `src/steward/space/writer-resolver-live.ts` | FU-CHAIN-CUT-MAIL-QUEUE-KIND-2 |
| `src/kit/op-phase/live.ts` | FU-CHAIN-CUT-MAIL-QUEUE-KIND-2 |
| `src/kit/decision-bus/index.ts` | FU-CHAIN-CUT-MAIL-QUEUE-KIND-3 |
| `src/op-context-bus/crown-digest-approval.ts` | FU-CHAIN-CUT-MAIL-QUEUE-KIND-3 |
| `src/op-context-bus/bus.ts` | FU-CHAIN-CUT-MAIL-QUEUE-KIND-3 |
| `src/loop-agent/role-llm.ts` | FU-CHAIN-CUT-MAIL-QUEUE-KIND-3 |
| `src/loop-agent/v3/smart.ts` | FU-CHAIN-CUT-MAIL-QUEUE-KIND-3 |
