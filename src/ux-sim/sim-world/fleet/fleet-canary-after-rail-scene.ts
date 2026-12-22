import assert from 'node:assert/strict';
import { join } from 'node:path';
import { canaryScene } from './fleet-canary-after-rail.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FLEET-CANARY-AFTER-RAIL',
  title: 'Rail install fleet canaries',
  async run(ctx) {
    for (const mode of ['spot', 'open', 'fault', 'short', 'fixed', 'race'] as const) {
      const rows = await canaryScene(join(ctx.universeRoot, mode), mode);
      if (mode === 'short') {
        assert.deepEqual(rows.map(r => r.kind), ['canary-short']);
      } else if (mode === 'fixed') {
        assert(rows.length && rows.every(r => !r.spot && r.reason === 'ok'));
      } else {
        assert.equal(rows.length, 3);
        assert.equal(new Set(rows.map(r => r.host)).size, 3);
        assert.equal(rows.filter(r => r.spot).length, mode === 'spot' ? 3 : 1);
        assert.deepEqual(rows.map(r => r.goal.split('-')[0]).sort(), ['implement', 'repair', 'repair']);
        assert.equal(rows.filter(r => r.stage === 'S10' && r.reason === 'ok').length, mode === 'fault' ? 2 : 3);
        if (mode === 'fault') assert.deepEqual(rows.filter(r => r.spot).map(r => [r.stage, r.reason]), [['S2', 'host/workrepo-missing']]);
      }
      ctx.recorder.event(mode, { rows });
    }
    return { ok: true };
  },
}];
