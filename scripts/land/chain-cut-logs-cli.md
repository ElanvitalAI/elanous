# Logs CLI chain-cut evidence and scope handoff

Parent: CHAIN-CUT-LOGS-CLI · Release: 0.4.7

Evidence: CHAIN-CUT-LOGS-CLI-4 · Scope handoff: CHAIN-CUT-LOGS-CLI-R2-2

Outcome: bounded partial result

The combined contract extraction and trace late binding leave `src/cli/logs-cli.ts` in the largest SCC. Its size is 1,431 before and after (reduction 0 against the target of at least 17). The contract moves shared types out of the CLI, and trace dispatch defers loading the handler until requested. The land graph includes type imports and literal dynamic imports, so the trace edge remains visible after late binding. This PR records the partial result and follow-ups. Runtime changes are in the sibling PRs.

## PR readiness review

- **Parent graph requirement.** Largest SCC: 1431 → 1431 (reduction 0). The candidate still includes `src/cli/logs-cli.ts` in that component and falls short of the 17-file reduction target. The graph blocks below are the historical baseline and combined candidate measurements.
- **Handoff checkout.** The same graph command at base `f0779821d8776f84e8240c6a47c943a86b311de6`, with the report and its contract test in progress, measured a largest SCC of 1486 and confirmed dispatcher membership and the same 11 direct SCC edges. That is a separate checkout observation, outside the historical comparison window.
- **Parent behavior requirement.** The focused verification below covers registered CLI dispatch through the actual trace handler and records the candidate test counts.
- **Scope decision.** Cut status: scope-blocked. The dispatcher edit requires authorization beyond this cell's allowlist. This handoff is ready for review as a measured partial result. The parent cut remains open.

| Required path | FU owner | Edit to authorize in a follow-up PR | Acceptance check |
| --- | --- | --- | --- |
| `src/cli/logs-cli.ts` | OP | Add the dispatcher and its resolver consumers to the follow-up allowlist. Extract a shared target resolver and repoint the dispatcher and the relevant consumers so handlers can resolve targets without importing command dispatch. Use the remaining-edge inventory below to scope subsequent authorized slices. | Run `bun test src/cli/logs-cli-chain-cut.test.ts src/cli/logs-contract.test.ts src/cli/logs-cli.test.ts` and replay `bun scripts/land/tsc-radius.ts graph --why src/cli/logs-cli.ts` against the FU base and head. Check dispatcher SCC membership and largest SCC reduction before reporting cut status. |

## Measurement scope and replay

- Baseline: `f62afb68d774f36bc426918576a0c22d5eb6d899` (`origin/main` after fetch).
- Candidate: baseline with [contract PR #43247](https://github.com/joosung80/elanous-agent/pull/43247) at `5157554c3bb6f3f22e0a0abbdad2b20d63f7d6aa`, then [trace PR #43255](https://github.com/joosung80/elanous-agent/pull/43255) at `b7a13262f8bcc862d75c58d53da117a76334b281`. Both patch diffs start at their common base `91c5900f44ee19fa62c04c679631c3bc732df2e5`.
- In a detached worktree at the baseline, run `bun scripts/land/tsc-radius.ts graph --why src/cli/logs-cli.ts`. Then apply each common-base-to-head patch with `git apply --index --3way`, in the order above. At the overlapping import hunk, keep the contract type import and remove the eager trace handler import. At the dependency interface hunk, keep the new trace loader and the narrowed contract resolver signature. Stage the resolution so the graph includes the newly tracked contract file. `git write-tree` returned `d8ea4d00fe99988106f7b657bacb742987a1ba85`.
- Repeat the graph command in the same worktree. The blocks below retain the summary, the CLI membership line, and every direct edge into the largest SCC. Timings vary across runs. The candidate is a measurement snapshot of the two open sibling PRs.

## Baseline graph

```text
TSC_GRAPH files=9170 edges=35874 buildMs=1454 closureMs=46 sccs=7590 largestScc=1431 closure p50=75 p75=3883 mean=1620 p90=3885 max=5942
TSC_WHY src/cli/logs-cli.ts closure=3882 inLargestScc=true fanIn=27 fanOut=30
TSC_WHY_EDGE src/cli/logs-cli.ts → src/cli/turn-life-trace.ts closure=3882 inLargestScc=true
TSC_WHY_EDGE src/cli/logs-cli.ts → src/self-implement/graph-templates.ts closure=3882 inLargestScc=true
TSC_WHY_EDGE src/cli/logs-cli.ts → src/self-implement/run-ledger.ts closure=3882 inLargestScc=true
TSC_WHY_EDGE src/cli/logs-cli.ts → src/cli/logs-warm-reuse-stats.ts closure=3882 inLargestScc=true
TSC_WHY_EDGE src/cli/logs-cli.ts → src/cli/logs-timeline.ts closure=3882 inLargestScc=true
TSC_WHY_EDGE src/cli/logs-cli.ts → src/cli/logs-tool-durations.ts closure=3882 inLargestScc=true
TSC_WHY_EDGE src/cli/logs-cli.ts → src/cli/logs-model-input.ts closure=3882 inLargestScc=true
TSC_WHY_EDGE src/cli/logs-cli.ts → src/cli/logs-degenerate.ts closure=3882 inLargestScc=true
TSC_WHY_EDGE src/cli/logs-cli.ts → src/cli/logs-fields.ts closure=3882 inLargestScc=true
TSC_WHY_EDGE src/cli/logs-cli.ts → src/cli/logs-unclosed.ts closure=3882 inLargestScc=true
TSC_WHY_EDGE src/cli/logs-cli.ts → src/cli/logs-abandoned-draft-prs.ts closure=3882 inLargestScc=true
```

## Candidate graph

```text
TSC_GRAPH files=9171 edges=35878 buildMs=1372 closureMs=47 sccs=7591 largestScc=1431 closure p50=75 p75=3884 mean=1621 p90=3886 max=5943
TSC_WHY src/cli/logs-cli.ts closure=3883 inLargestScc=true fanIn=26 fanOut=31
TSC_WHY_EDGE src/cli/logs-cli.ts → src/self-implement/graph-templates.ts closure=3883 inLargestScc=true
TSC_WHY_EDGE src/cli/logs-cli.ts → src/self-implement/run-ledger.ts closure=3883 inLargestScc=true
TSC_WHY_EDGE src/cli/logs-cli.ts → src/cli/turn-life-trace.ts closure=3883 inLargestScc=true
TSC_WHY_EDGE src/cli/logs-cli.ts → src/cli/logs-warm-reuse-stats.ts closure=3883 inLargestScc=true
TSC_WHY_EDGE src/cli/logs-cli.ts → src/cli/logs-timeline.ts closure=3883 inLargestScc=true
TSC_WHY_EDGE src/cli/logs-cli.ts → src/cli/logs-tool-durations.ts closure=3883 inLargestScc=true
TSC_WHY_EDGE src/cli/logs-cli.ts → src/cli/logs-model-input.ts closure=3883 inLargestScc=true
TSC_WHY_EDGE src/cli/logs-cli.ts → src/cli/logs-degenerate.ts closure=3883 inLargestScc=true
TSC_WHY_EDGE src/cli/logs-cli.ts → src/cli/logs-fields.ts closure=3883 inLargestScc=true
TSC_WHY_EDGE src/cli/logs-cli.ts → src/cli/logs-unclosed.ts closure=3883 inLargestScc=true
TSC_WHY_EDGE src/cli/logs-cli.ts → src/cli/logs-abandoned-draft-prs.ts closure=3883 inLargestScc=true
```

## Focused verification

- Candidate: `bun test src/cli/logs-cli-chain-cut.test.ts src/cli/logs-contract.test.ts src/cli/logs-cli.test.ts` — 177 pass, 0 fail. Includes registered Commander dispatch through the actual trace handler against an isolated SQLite fixture.
- Candidate: `bun test src/cli/turn-life-trace.test.ts src/cli/logs-pagination.test.ts scripts/land/tsc-radius.test.ts src/kit/tsc-radius/graph.test.ts` — 25 pass, 0 fail.
- Packet: `bun test scripts/land/chain-cut-logs-cli.test.ts` checks the outcome against the measurements and the follow-up inventory against the candidate's direct SCC edges. The initial run failed on the missing packet.

## Remaining-edge follow-ups

Paths are direct imports from `src/cli/logs-cli.ts` into the largest SCC. OP owns this follow-up inventory and requests path authorization before each slice. Start by separating shared target resolution from command dispatch, then remeasure to determine which edges still have return paths. Keep graph-template and ledger changes in separate reviewed slices.

| Import target | Follow-up |
| --- | --- |
| `src/self-implement/graph-templates.ts` | Move the CLI's structural coverage contract to a leaf type module and compose the real template provider at the coverage command entry. Verify recompute output and remeasure the literal import edge. |
| `src/self-implement/run-ledger.ts` | Extract the read-only ledger reader required by the Pod observation summary into a leaf reader and verify local and federated counts. |
| `src/cli/turn-life-trace.ts` | Move trace target lookup to the shared resolver so the handler no longer imports the logs dispatcher. Keep the registered trace fixture green, then remeasure the return path. |
| `src/cli/logs-warm-reuse-stats.ts` | Point warm-reuse target lookup at the shared resolver and rerun warm-reuse stats coverage. |
| `src/cli/logs-timeline.ts` | Point timeline target lookup at the shared resolver and verify timeline rendering and export. |
| `src/cli/logs-tool-durations.ts` | Point duration target lookup at the shared resolver and rerun tool-duration tests. |
| `src/cli/logs-model-input.ts` | Move target lookup and time parsing to shared leaf modules and rerun model-input tests. |
| `src/cli/logs-degenerate.ts` | Point scan target lookup at the shared resolver and audit its ledger-path import for a separate leaf extraction. Rerun degenerate scan tests. |
| `src/cli/logs-fields.ts` | Point field target lookup at the shared resolver and remeasure after the degenerate scan is separated. Rerun field coverage tests. |
| `src/cli/logs-unclosed.ts` | Point unclosed target lookup at the shared resolver and rerun unclosed-event tests. |
| `src/cli/logs-abandoned-draft-prs.ts` | Point draft lookup at the shared resolver and audit the federated ledger return path. Rerun abandoned-draft tests. |
