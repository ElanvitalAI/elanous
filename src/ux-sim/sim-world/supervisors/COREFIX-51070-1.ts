import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ENVIRONMENT_REFUSAL } from '../../../kit/fleet-conductor/body-environment.js';
import { nodeHarvest, nodePlace, nodeReport, readLedger } from '../../../kit/fleet-conductor/graph-nodes.js';
import { rig } from '../fleet/spot-edge-conductor.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COREFIX-51070-1', title: 'A real failure after an environment retry appears in the yield report',
  async run(ctx) {
    const id = 'COREFIX-51070-1';
    let answer = '';
    const r = rig(join(ctx.universeRoot, 'conductor'), id, () => false, { readBatch: () => answer });
    const d = r.d(new Date('2026-12-23T00:00:00Z'));
    r.hosts = ['fixture-one'];
    nodePlace(d);
    assert.equal(r.launches.length, 1);
    answer = JSON.stringify({ plan: { slots: { slots: 1 } }, envelopes: [{ id, state: 'refused', summary: ENVIRONMENT_REFUSAL }] });
    nodeHarvest(d);
    assert.equal(readLedger(d).goals[id]?.cls, 'environment');
    r.hosts = ['fixture-two'];
    nodePlace(d);
    assert.equal(r.launches.length, 2, 'environment refusal must be retried');
    answer = JSON.stringify({ plan: { slots: { slots: 1 } }, envelopes: [{ id, state: 'failed', summary: 'tests are red' }] });
    nodeHarvest(d);
    const ledger = readLedger(d);
    assert.equal(ledger.goals[id]?.cls, 'environment', 'exercise the stale class');
    assert.deepEqual(Object.values(ledger.batches).map(b => b.outcomes?.[0]?.class), ['environment', 'agent-fail']);
    nodeReport(d);
    const report = JSON.parse(readFileSync(join(r.dir, 'last-tick.json'), 'utf8')) as { top_drops: Array<{ cls: string; n: number }> };
    assert.deepEqual(report.top_drops, [{ cls: 'unclassified', n: 1 }]);
    return { ok: true };
  },
}];
