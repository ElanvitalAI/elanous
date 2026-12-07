# CFG-DEFAULT-HARNESS-GATES-R2-2 (0.4.7)

Parent CFG-DEFAULT-HARNESS-GATES-R2. Depends on the R2-1 scope audit in #42653.

## S

The audit traced all four harness gate settings through their readers and writers. At base `7edfc5e058`, the parser still supplies warn and 50 for expose mode and revert depth, and the writer still persists both fields. The PWA child LLM settings and setup API persist the two budget preferences.

## C

The migration requires coordinated edits to the central defaults, parser, retirement list, schema, and serializer. In particular, removing a parser entry alone still leaves the writer's raw fallback, which can re-emit the legacy key. The config-hub files are outside the editable scope. The reader and compatibility coverage also needs its own implementation budget.

## Q

What scope must the follow-up authorize to retire fixed defaults while preserving existing user choices and legacy config loading?

## A

Scope stop. This patch delivers the handoff and its contract test. FU: `CFG-DEFAULT-HARNESS-GATES-R3`. Use the expanded allowlist below, with separate bounded PRs for revert depth and expose mode. Confirm authorization to retire explicit overrides before changing either legacy key. Require old config to load with the retirement diagnostic and save without reintroducing retired keys.

## 남긴 키

- `harness.exposeGate` stays writable with default `warn`. Preserve explicit `strict` until the follow-up settles its migration, including Pod snapshots.
- `harness.revertGuard.depth` stays writable with default `50`. Preserve valid explicit depths until the follow-up settles their migration.
- `harness.budgetGate.minHeadroomPercent` (default `15`) and `harness.budgetGate.onShortfall` (default `next-provider`) stay as user preferences. The PWA settings, setup API, and generic config CLI can set them. Keep the sibling `maxUsedPercent` settings.

## Editable-file expansion

- Shared config hub: `src/user-config.ts` (defaults, parser, and `RETIRED_CONFIG_KEYS`), `src/user-config/schema.ts` (harness shape), and `src/user-config/write.ts` (typed and raw save paths). Include `src/user-config.test.ts` for legacy load/save coverage.
- Revert depth: `src/self-implement/orchestrator.ts`, `src/self-implement/revert-guard.ts`, `src/self-implement/revert-guard.test.ts`, and a dedicated policy pack under `graphs/policies/`.
- Expose mode: `src/self-implement/gate-cli.ts`, `src/self-implement/host-regate.ts`, `src/self-implement/seams.ts`, `src/task-orchestrator/surfaces/pod-config-snapshot.ts`, and the focused `src/self-implement/expose-gate-wiring.test.ts` and `src/task-orchestrator/surfaces/pod-config-snapshot.test.ts` tests. Keep the host and Pod paths aligned.
- Budget preferences have no retirement scope in this FU. Reusing the LLM policy headroom default would require preserving the settings API and its override precedence.

사용자에게 무엇: Existing gate settings still work, and the follow-up names the exact files required to move the fixed defaults safely.

지도 갱신 메모: none

## Verification

Importers before → after: 529 → 529. The campaign's lexical count uses the same tracked `src/*.ts` scope at the base and handoff, including tests. Reproduce with `git grep -l -E "user-config(\.js)?['\"]" <ref> -- 'src/*.ts' | wc -l` at each revision.

- Contract: 1 expected failure before the handoff existed. Final result: 1 pass, 0 fail.
- Existing gate/config behavior: 50 pass, 0 fail across the exposure, revert guard, child preference, setup API, and Pod snapshot suites.
- Light ratchets and rules contract: 178 pass, 0 fail.
- Changed-file typecheck: local scoped check passed. Remote self gate was unmeasured at dirty-tree preflight.
- Follow-up behavior: pending FU implementation.

Co-authored-by: fleet-batch <fleet-batch@elanous.local>
