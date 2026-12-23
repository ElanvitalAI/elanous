import assert from 'node:assert/strict';
import { join } from 'node:path';
import { canaryScene } from '../fleet/fleet-canary-after-rail.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FLEET-CANARY-SPOT-DOOR',
  title: 'The after-rail canary runs on spot hosts',
  async run(ctx) {
    const rows = await canaryScene(join(ctx.universeRoot, 'spot'), 'spot');
    assert.equal(rows.length, 3);
    assert.equal(new Set(rows.map(row => row.host)).size, 3);
    assert(rows.every(row => row.spot && row.stage === 'S10' && row.reason === 'ok'));
    assert.deepEqual(rows.map(row => row.goal.split('-')[0]).sort(), ['implement', 'repair', 'repair']);
    ctx.recorder.event('spot-canary', { rows });
    return { ok: true };
  },
}];
