# Browser snapshot token diet

S: Full-page snapshots include unrelated navigation even when the task region is known.
C: Those lines consume context and can exhaust the existing snapshot line limit before task controls appear.
Q: Can the caller read only its task region without losing controls or exposing field values?
A: Pass an optional CSS `selector` to the desktop or companion snapshot tool. The first matching top-document region is printed using the existing formatter and policy limits. Omit the selector for discovery. Missing or inaccessible regions fail explicitly; scoped reads remain text-only. Full-page reads with sparse named content now include guarded visual assistance (see `browser-accessibility-tree-fallback.md`).

The synthetic `supervisors/GOAL-BROWSER-SNAPSHOT-TOKEN-DIET-PROOF` scene runs `BrowserPane.agentAction` against three CDP fixtures with the same checkout region and increasing navigation noise. The before path retains the previous full-page formatting. Both columns use `src/tokens.ts:estimateTokens` on snapshot text only (a heuristic, not provider billing or full JSON-envelope tokens).

| Unrelated links | Before: full page | After: checkout region | Reduction |
| --- | ---: | ---: | ---: |
| 20 | 226 | 14 | 93.8% |
| 60 | 636 | 14 | 97.8% |
| 100 | 1,046 | 14 | 98.7% |
| **Median estimated snapshot tokens** | **636** | **14** | **97.8%** |

Observation: each response includes `estimatedTokens`; the scene records the paired samples and median in `browser.snapshot.tokens`.
Decision basis: scope is explicitly chosen by the caller; no automatic relevance guess, model call, or vision request.
Recovery and handoff: retry with a corrected selector, omit it to discover the full page, or request a screenshot when visual context is needed. Selecting a field's value subtree is refused.

Mutation: remove `args` from the desktop `snapshotAction(cdp, limits, args)` call. The same scene must turn RED for region preservation, explicit selector failures, and the median reduction.
Limits: synthetic fixture evidence only; full AX tree is still fetched locally, so this reduces model-facing text, not CDP transfer cost. Process lifecycle edges (setsid, double-fork, sync-busy, reaper, Windows process handling, inherited-fd) are n/a: this change starts no processes.
