import assert from 'node:assert/strict';
import { cpSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { readOpsRegistry } from '../../../kit/ops-values/registry.js';
import { requireOpsReach } from '../../../kit/ops-values/index.js';
import { checkOpsValueReach } from '../../../kit/ops-values/reach-check.js';
import { movedEntries, named, OLD_ENTRY_HELP } from '../old-entries.js';
import type { SimWorldScenario } from '../types.js';

// The land-train values registered on 2026-12-31, all for headquarters. A new one is allowed.
const LAND_ROWS = named(`
  intake.release_must_land pre_rebase.per_tick_max freshness.max_green_age_min freshness.new_ratchet_green_min freshness.reads_after_landing
  freshness.receipt_keep_h freshness.desk_waiting_max freshness.desk_green_lands_min freshness.hand_green_lands_min intake.pick_waits_intake_sec
  system_share_pct check_pool_hosts system_lands.left system_lands.read.on system_lands.reviewed.on system_lands.hand_back_min system_lands.fleet.left
  system_lands.named hand_compare_sample_pct individual.stall_min individual.unread_rides individual.recovery_min individual.clash_repairs
  individual.clash_repair_hours intake.workers intake.repair_workers train.fresh_first train.max_cars train.min_cars freshness.big_green_lands
  proof_only.on merge_bundle merge_rides merge_spacing_sec urgent_first.on urgent_first.board_within_min urgent_first.compare_min
  system_lands.warn_left_pct intake.resolve.parts freshness.gained_wait_min
`, 'headquarters');

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-SHARED-RED-1393DFC9817442E607DCEC55-PROOF',
  title: 'Land train registry reach remains declared',
  async run(ctx) {
    const source = join(process.cwd(), 'graphs/policies');
    const dir = join(ctx.universeRoot, 'policies');
    mkdirSync(dir, { recursive: true });
    cpSync(join(source, 'ops-values.yaml'), join(dir, 'ops-values.yaml'));
    cpSync(join(source, 'ops-values'), join(dir, 'ops-values'), { recursive: true });
    // A separate, unrelated PR row is merged through the same registry reader.
    writeFileSync(join(dir, 'ops-values', 'proof-unrelated.yaml'), 'keys:\n  proof-unrelated.yaml#limit: { type: int, min: 0, max: 7, owner: OP, reach: headquarters }\n');
    const registry = readOpsRegistry(join(dir, 'ops-values.yaml'));
    const rows = registry.keys.filter(row => row.file === 'land-train.yaml');
    const reach = (list: ReturnType<typeof readOpsRegistry>['keys']) => Object.fromEntries(list.filter(row => row.file === 'land-train.yaml').map(row => [row.pattern.split('#')[1]!, row.reach]));
    assert.deepEqual(movedEntries(LAND_ROWS, reach(rows)), [], `land-train rows gone or reached otherwise. ${OLD_ENTRY_HELP}`);
    for (const row of rows) assert.ok(row.reach, `${row.pattern} says no reach`);
    // The comparison itself, through the same reader: one row more is no change, an old one that reaches elsewhere or is gone is.
    const part = join(dir, 'ops-values', 'land-train.yaml'), shipped = readFileSync(part, 'utf8');
    const line = shipped.split('\n').find(text => text.includes('land-train.yaml#merge_rides:'))!;
    const seen = [`${shipped.trimEnd()}\n${line.replace('merge_rides', 'row_of_tomorrow')}\n`, shipped.replace(line, line.replace('reach: headquarters', 'reach: launch')), shipped.replace(`${line}\n`, '')]
      .map(text => { writeFileSync(part, text); return movedEntries(LAND_ROWS, reach(readOpsRegistry(join(dir, 'ops-values.yaml')).keys)).join(); });
    writeFileSync(part, shipped);
    assert.deepEqual(seen, ['', 'merge_rides', 'merge_rides'], 'the comparison must tell an added row from a changed one');
    const landRegistry = { ...registry, keys: rows };
    requireOpsReach(landRegistry);
    checkOpsValueReach(landRegistry, [], [], []);
    const unrelated = registry.keys.find(row => row.pattern === 'proof-unrelated.yaml#limit');
    assert.equal(unrelated?.reach, 'headquarters');
    assert.equal(unrelated?.min, 0);
    assert.equal(unrelated?.max, 7);
    ctx.recorder.event('land-train-reach', { checked: rows.length, unrelatedRetained: true });
    return { ok: true };
  },
}];
