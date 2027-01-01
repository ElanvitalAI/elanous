// Policy defaults and registry validation use the same readers as the conductor and ops-value door.
import assert from 'node:assert/strict';
import { loadFleetConductorPolicy } from '../../../kit/fleet-conductor/graph-nodes.js';
import { checkValue, ruleFor } from '../../../kit/ops-values/index.js';
import { loadOpsRegistry } from '../../../kit/ops-values/reader.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REPAIR-START-POLICY-VALUES',
  title: 'Repair-start and placement-time policies have validated defaults',
  async run(ctx) {
    const policy = loadFleetConductorPolicy(undefined, ctx.universeRoot);
    assert.equal(policy.placement.repairStartsMax, 4);
    assert.equal(policy.refill.otherShare, 0.4);
    assert.equal(policy.refill.placeBudgetSec, 90);
    const { reg, error } = loadOpsRegistry();
    assert.ok(reg, error ?? 'registry missing');
    const repair = ruleFor(reg, 'fleet-conductor.yaml#placement.repair_starts_max');
    const share = ruleFor(reg, 'fleet-conductor.yaml#refill.other_share');
    const budget = ruleFor(reg, 'fleet-conductor.yaml#refill.place_budget_sec');
    assert.ok(repair && share && budget, 'policy values must be registered');
    assert.equal(checkValue(repair, repair.pattern, 4, 4), null);
    assert.equal(checkValue(share, share.pattern, 0.4, 0.4), null);
    assert.equal(budget.type, 'int');
    assert.equal(budget.min, 30);
    assert.equal(budget.max, 180);
    for (const n of [30, 90, 180]) assert.equal(checkValue(budget, budget.pattern, n, 90), null);
    for (const n of [0, 29, 181]) assert.notEqual(checkValue(budget, budget.pattern, n, 90), null);
    assert.notEqual(checkValue(budget, budget.pattern, 'unknown', 90), null);
    ctx.recorder.event('repair-start-policy-values', { repairStartsMax: 4, otherShare: 0.4, placeBudgetSec: 90 });
    return { ok: true };
  },
}];
