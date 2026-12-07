# CFG-DEFAULT-FINANCE-R2-2 (0.4.7)

Parent CFG-DEFAULT-FINANCE-R2. Depends on CFG-DEFAULT-FINANCE-R2-1 (#42663).

Done-when: Record the scope stop and the FU for supplying the existing configuration and finance-reader paths before implementation.

## S

The [R2-1 scope audit](finance-defaults-scope.md) traced 12 settings across `finance.dig.autoGoal`, `finance.kg`, `finance.replay.autoGoal`, and the scalar `finance.relaxedGates`. The generic configuration CLI can persist overrides for all 12. The audit identified 10 production paths for retiring all targeted settings, with at least two more files if both focused tests need changes.

## C

Status: Blocked

The parent candidate file list is required to identify which audited paths are missing. An all-settings migration also exceeds the approximate ten-file budget once focused coverage is included. The inventory discrepancy (11 in the campaign, 12 in the audit) and the eligibility of user-writable settings require a decision before retirement.

## Q

Which audited paths and eligible settings should the parent authorize for the next implementation slice?

## A

FU: Supply the parent candidate file list and add missing existing configuration and finance-reader paths before implementation.

Compare the parent list against the paths below, confirm the eligible settings and existing preference usage, and authorize bounded slices with their focused tests. Preserve unrelated finance settings, explicit KG caller overrides, and the existing arming and trade-gate behavior until the migration contract is decided. Include legacy load/save coverage and assess `test/dig-goal-armer.test.ts` and `src/dispatch/replay-goal-armer.test.ts` in the implementation budget.

## Configuration paths

- `src/user-config.ts` — defaults, parsing, and legacy-key retirement diagnostics.
- `src/user-config/types.ts` — optional finance settings.
- `src/user-config/write.ts` — serialization of finance settings and retained siblings.

## Finance-reader paths

- `src/dispatch/dig-goal-armer.ts` — dig arming and fallbacks.
- `src/dispatch/replay-goal-armer.ts` — replay arming, budget, and time window.
- `src/nexus/index.ts` — dig and replay poller gates.
- `src/domains/dashboard-data.ts` — dig and replay arming display.
- `src/domains/kg-extract.ts` — extraction preference fallback.
- `src/domains/kg-consolidate.ts` — extraction and anomaly-dig preference fallbacks.
- `src/nexus/api/trade-proposal.ts` — relaxed-gate check for trade proposals.

## Verification

Migration verification: Pending

Defaults are still served by the existing configuration and readers. The handoff contract covers the FU and audited paths. Migration and its behavior checks remain FU work.

사용자에게 무엇: The follow-up has the existing file inventory needed to authorize implementation.

지도 갱신 메모: none
