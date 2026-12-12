# CFG-DEFAULT-FINANCE-R2-1 — finance default scope audit

Snapshot: `e0e058e7ad`, working tree; investigation only, no runtime changes. The parent candidate *file list* was not supplied in the ask and was not found in `내부 문서 `FLEET-CLEANUP-CAMPAIGNS``; therefore claims that a particular file was absent from that list cannot be verified. The campaign (§1b, line 31) names `finance.{dig,kg,replay,relaxedGates}.*` and says 11 leaves. The source actually declares **12**: 4 dig + 2 kg + 5 replay + the scalar `relaxedGates` (not a `.*` child). Confirm the intended inventory with the parent before retirement; none is silently excluded here. `finance.enabled`, `autoLoop`, `liveOrders` and other sibling fields are not in this audit.

## OP decision — 0.4.13 (msg #369388)

Audit all 12 leaves in the inventory below. **Retire none**: all 12 have a generic user configuration writer and runtime readers; `finance.relaxedGates` is a trading safety gate and remains configurable. The permitted file list for retirement is empty: retirement exceeds the 10-file budget once tests are included and offers no benefit. The paths in the hypothetical retirement analysis below are outside that permitted list; they are not an authorization to modify those files. This decision supersedes the earlier request to confirm inventory and file scope.

## Exact inventory and consumers

All defaults are from `FINANCE_DEFAULTS` in `src/user-config.ts:1458-1466`; optional field types are in `src/user-config/types.ts:1547-1555,1573`. The parser is `buildUserConfig` (`src/user-config.ts:2750-2753,3237-3272`). Each row names runtime readers; common serialization readers/writers are described below. Paths are relative to repository root.

| Key (prefix `finance.`) | Default (type) | Runtime reader(s) and decision |
|---|---|---|
| `dig.autoGoal.enabled` | `false` (boolean) | `src/dispatch/dig-goal-armer.ts:70-71,188-189`; `src/nexus/index.ts:2736-2740` starts poller only on strict true; `src/domains/dashboard-data.ts:393-398` displays arming |
| `dig.autoGoal.maxPerDay` | `2` (number) | `src/dispatch/dig-goal-armer.ts:201-205`, nullish fallback 2 |
| `dig.autoGoal.maxTurns` | `6` (number) | `src/dispatch/dig-goal-armer.ts:166`, nullish fallback 6 |
| `dig.autoGoal.independentChecker` | `false` (boolean) | `src/dispatch/dig-goal-armer.ts:77-81,182`, strict true chooses checker |
| `kg.extract.enabled` | `false` (boolean) | `src/domains/kg-extract.ts:91-95`, `opts.enabled` overrides config; `src/domains/kg-consolidate.ts:82-85`, `opts.extractEnabled` overrides dynamic `cfgBool` |
| `kg.anomalyDig.enabled` | `false` (boolean) | `src/domains/kg-consolidate.ts:43-46,88-95`, `opts.armAnomalyDig` overrides dynamic `cfgBool` |
| `replay.autoGoal.enabled` | `false` (boolean) | `src/dispatch/replay-goal-armer.ts:69-72,192-193`; `src/nexus/index.ts:2751-2755` starts poller only on strict true; `src/domains/dashboard-data.ts:393-398` displays arming |
| `replay.autoGoal.maxTurns` | `3` (number) | `src/dispatch/replay-goal-armer.ts:171`, nullish fallback 3 |
| `replay.autoGoal.tokenCap` | `80000` (number) | `src/dispatch/replay-goal-armer.ts:169`, nullish fallback 80000 |
| `replay.autoGoal.windowStartHour` | `6` (number) | `src/dispatch/replay-goal-armer.ts:81-84,203-205`, nullish fallback 6, local-hour window |
| `replay.autoGoal.windowEndHour` | `7` (number) | `src/dispatch/replay-goal-armer.ts:81-84,203-205`, nullish fallback 7, exclusive end |
| `relaxedGates` | `false` (boolean) | `src/nexus/api/trade-proposal.ts:104-106`, only when live requested and config strict true; exceptions fail closed |

### Value precedence and serialization

Missing config file returns default config (`src/user-config.ts:2199,2750-2752`). Otherwise parser reads the raw finance object (`:2792,3237-3272`); booleans use `=== true`. Numeric parser uses `Number(raw ?? default) || default` and clamps: dig daily 1–5, dig turns 1–12, replay turns 1–6, token cap 20000–200000, start 0–23, end 1–24. In particular start **0 becomes 6** due to `|| 6`; the apparent clamp lower bound is not an accepted zero. Armer consumers use their own nullish fallbacks as listed. KG explicit options have precedence over config (including explicit `false`). Do not remove option overrides as part of config retirement.

All twelve leaves have a **real generic user preference writer**: `elanous config set <path> <value>` in `src/index.ts:9248-9254,9270-9283`. It parses the value, calls `setConfigPath` (`src/index.ts:9671-9692`) on the dotted key, calls `saveUserConfig`, reloads, and rejects a mismatching round-trip. `src/user-config/write.ts:299-311` (`serializeUserConfig`) serializes all four groups, and `src/user-config.ts:3984` (`saveUserConfig`) invokes serialization. This serializer is a persistence mechanism, not by itself a preference-setting UI. In the isolated `--test` instance, `config set finance.dig.autoGoal.maxPerDay 4 --no-backup` returned `set finance.dig.autoGoal.maxPerDay = 4`, and a separate `config get finance.dig.autoGoal.maxPerDay` returned `4`; the test value was restored to `2`. This exercises one leaf, not every possible parser value. No *leaf-specific* UI setter was established; generic CLI support alone does not prove that anyone has used it in production. Direct edits of config remain possible. `src/autopilot/build/isolated-instance.ts:107` initializes a disarmed isolated instance, not a user preference; `test/dig-goal-armer.test.ts:24-27,182-186` and `src/dispatch/replay-goal-armer.test.ts:18` are fixtures, not preference writers. Before declaring any gate eligible under campaign §1a, verify interactive surfaces and deployed config usage; the campaign's host inventory is historical and is not independent proof of absence of preferences. In particular the two arming gates and `relaxedGates` have explicit safety consequences; do not infer that a fixed false can replace user choice without that decision.

## Follow-on implementation paths and size

For a hypothetical retirement of **all 12**, these 10 unique production paths are directly implicated (not a claim they were all in the unavailable candidate list):

1. `src/user-config.ts` — default object, raw parser, `RETIRED_CONFIG_KEYS` (`:2468`), compatibility logging.
2. `src/user-config/types.ts` — optional field declarations.
3. `src/user-config/write.ts` — stop serialization of retired leaves without losing non-target siblings.
4. `src/dispatch/dig-goal-armer.ts` — four readers and fallback behavior.
5. `src/dispatch/replay-goal-armer.ts` — five readers and fallback behavior.
6. `src/nexus/index.ts` — two poller gates.
7. `src/domains/dashboard-data.ts` — two displayed gates.
8. `src/domains/kg-extract.ts` — config fallback; retain explicit option.
9. `src/domains/kg-consolidate.ts` — dynamic readers; retain explicit options.
10. `src/nexus/api/trade-proposal.ts` — relaxed-gate consumer.

The enumerated production count is **10**. It already consumes the approximate ten-file budget **before tests**. At minimum `test/dig-goal-armer.test.ts:173-186` asserts the type/parser/wire and `src/dispatch/replay-goal-armer.test.ts:18,37` supplies configurable values; each needs review or change when those contracts are removed. `src/autopilot/build/isolated-instance.ts:107` and `src/autopilot/build/config-isolation.test.ts:52` are additional affected initialization/type and fixture candidates, depending on the chosen migration. Thus at least 12 files if both focused test files change; approximately ten **does not fit** a single all-keys implementation including tests. Split only after confirming target eligibility, with one compatibility strategy for old files (`RETIRED_CONFIG_KEYS`, campaign §1a) and behavior tests for retained unrelated finance fields. Because the parent file list is unavailable, all ten are *verified required-path candidates*, not verifiably missing from a supplied list; compare against the actual parent list before implementation.

## Verification limits

Focused check `bun test scripts/finance-defaults-scope.test.ts` after restoration: `1 pass`, `0 fail`, `72 expect() calls`. Removing `src/nexus/index.ts` from the dig-enabled row produced `(fail) Every targeted finance key has an evidence-backed scope decision` and `0 pass / 1 fail`; restoring it passed. Mutation: change the reported `dig.autoGoal.maxPerDay` from `2` to `3`; the same check fails verbatim with `Expected: "2"` and `Received: "3"`, then passes after restoration. The check covers the twelve literal keys/defaults, cited runtime file existence, and explicit writer/file-budget classifications; it does not establish completeness of all reader or writer searches.

The requested `sim new` scaffold writes three separate files: `src/ux-sim/worlds/packs/config/finance-defaults-scope.yaml`, `src/ux-sim/worlds/expect/config/finance-defaults-scope.json`, and `src/ux-sim/sim-world/config/finance-defaults-scope.ts` (`src/ux-sim/simkit/scaffold.ts:18-36,60-66`). The instruction permits this report plus only one additional adjacent test/sim file, so the generated three-file scene cannot be retained under that scope. The green scene is not claimed. Parent must resolve the file-scope conflict to carry a persistent SimKit scene.
