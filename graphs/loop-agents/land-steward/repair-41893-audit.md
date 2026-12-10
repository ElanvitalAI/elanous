# PR #41893 landing repair audit

Snapshot: 2026-12-08 09:05 UTC. Fetched `origin/main` and `pull/41893/head` (`hand-agy-3/llm-policy-uses-wiring`) directly; no checkout or modification of the PR branch. Audit worktree `HAND-AGY-10/land-repair-41893-1-20261208` starts at fetched `origin/main`.

- Fetched `origin/main`: `84a2044e6d69e9b54b6aebb57f1eb238c4fd4760`
- Fetched PR #41893 head: `dfeaa3824e4f1523f0d3cbc98e0c154815e92fb3`
- Merge base: `da934d295c25f08cbcf244bce51175a0b671e5c3`

## Equivalence & supersession verdict

**Not superseded on `origin/main` (`84a2044e6d69e9b54b6aebb57f1eb238c4fd4760`).** Neither of PR #41893's two policy-wiring behaviors is implemented on this `origin/main` snapshot, so no superseded comment or no-push closure was posted to PR #41893 and repair sub-cells (`LAND-REPAIR-41893-2`..`-5`) should proceed:

1. **Route `use` veto (`uses.<use>=false`):**
   - `src/llm-route/route-store.ts:91,129` defines `accountPolicyVeto(def: RouteDef)` and calls `brainDoorVeto(def) ?? accountPolicyVeto(def)` without passing `use`, and does not check `row.uses[policyUse] !== false`.
   - `src/llm-route/router.ts:198,218` defines `veto?: (def: RouteDef) => string | null` and invokes `input.veto?.(def)` without `use`.
   - `src/kit/resource-facts/llm-decide.ts` does not export `decidedAccountsForUse`.
   - Observed behavior on `origin/main`: when `default` sets `uses: { review: false, judge: false, implementation: true }`, `pickRoute` still selects `codex-default` for `review` and `judge` instead of vetoing it to the fallback subscription route.
2. **Listed Codex credit order (`credit_order: listed`):**
   - `src/kit/resource-facts/llm-decide.ts:247-248` computes `d.creditRoute[provider]`, but does not export `decidedCreditRoute`.
   - `src/oauth/codex-account-rotation.ts:88-127,280-360` omits `creditOrder` on `RotationInput` and `creditCandidatesByPolicy`, and `decideCodexRotation` / `creditCandidatesByBalance` sort candidates strictly by descending `creditBalance` (`b.creditBalance! - a.creditBalance!`).
   - `src/oauth/codex-account-store.ts` does not import `decidedCreditRoute` or `creditCandidatesByPolicy` into `inspectCodexRotation`, `resolveCodexAccountForRun`, or `resolveRunFallback`.
   - Observed behavior on `origin/main`: when `credit_order: listed` prioritizes a lower-balance account ahead of a higher-balance exhausted `default` account, `decideCodexRotation` returns `credits-allowed` (`to: undefined`) instead of rotating in listed order.

## Read-only mergeability check

Read-only `git merge-tree --write-tree 84a2044e6d69e9b54b6aebb57f1eb238c4fd4760 dfeaa3824e4f1523f0d3cbc98e0c154815e92fb3` exited `0` (resulting tree `d441760691acde308cd20e84e5b1d51d566ffff5`, zero textual conflicts). This equivalence audit does not push to PR #41893 or close it; downstream repair slices port and verify the changes cleanly onto current `main`.
