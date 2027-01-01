import { strict as assert } from 'node:assert';
import { join } from 'node:path';
import { simWorldScenarios as outageScenarios } from '../fleet/split-kept-on-status-outage.js';
import { splitScene } from '../fleet/GOAL-SPLIT-CARRIED-TO-HQ-PROOF.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-POST-LAND-CORE-50630-PROOF',
  title: 'Split delivery survives board failures',
  async run(ctx) {
    // Run the shared outage proof: empty/throwing status, complete children and a throwing live ledger.
    const outage = await outageScenarios[0]!.run(ctx);
    assert.equal(outage.ok, true);

    // Unaffected path: the cell takes both steps and the goal waits for them.
    const normal = await splitScene('no-hq', join(ctx.universeRoot, 'normal'), ctx.random);
    assert.deepEqual(normal.worker, [0, 0]);
    assert.equal(normal.written.length, 1);
    assert.deepEqual(normal.steps, [['ENT-LEDGER-UNIFY-1', []], ['ENT-LEDGER-UNIFY-2', ['ENT-LEDGER-UNIFY-1']]]);
    assert.deepEqual(normal.waits, ['ENT-LEDGER-UNIFY-1', 'ENT-LEDGER-UNIFY-2']);
    assert.equal(normal.status, 'failed');
    return { ok: true };
  },
}];
