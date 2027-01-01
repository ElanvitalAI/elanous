import { join } from 'node:path';
import { setOpsValue } from '../../../kit/ops-values/door.js';
import { tickLand, type LandDeps, type PrInfo, type Receipt } from '../../../land-graph/land-graph.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LAND-REPAIR-50774-REST-REMAINING',
  title: 'The ramp registry and same-head landing admission both work',
  async run(ctx) {
    const root = join(ctx.universeRoot, `repair-50774-${ctx.seed}`);
    const writes = [];
    for (const key of ['lower_ratio', 'raise_ratio']) {
      writes.push(await setOpsValue({ key: `fleet-conductor.yaml#yield.capsule_ramp.${key}`, value: key === 'lower_ratio' ? 0 : 1, by: 'TC', why: 'exercise the zero threshold' }, { stateRoot: root }));
    }
    const head = 'a'.repeat(40);
    const pr: PrInfo = { number: 50774, head, base: 'main', state: 'OPEN', draft: false, title: 'Fleet conductor repair', author: 'fixture', files: ['src/kit/fleet-conductor/graph-nodes.ts'] };
    const results = [];
    for (const red of [true, false]) {
      const receipt: Receipt = { head, dir: root, rawDir: root, host: 'fixture', focused: ['route-by-yield.sim.test.ts'], ...(red ? { red: { failed: [{ name: 'ratchet', exit: 1 }] } } : {}) };
      const deps: LandDeps = { now: () => new Date('2026-12-24T00:00:00Z'), stateRoot: join(root, red ? 'red' : 'green'), mode: 'live', dry: true, slots: 1,
        listPrs: async () => [pr], prNow: async () => pr, receipt: () => receipt, olderReceiptHead: () => null,
        focused: () => ({ pass: 1, fail: 0 }), security: () => [], land: async () => { throw new Error('Dry tick attempted to land'); }, post: () => {}, record: () => {} };
      const tick = await tickLand(deps);
      results.push({ decision: tick.decisions[0], error: tick.error });
    }
    ctx.recorder.event('land.repair.50774', { writes, results });
    const ok = writes.every(w => w.ok) && results[0]?.decision?.cls === 'pregate-red' && results[1]?.decision?.action === 'land' && results.every(r => !r.error && r.decision?.head === head);
    return ok ? { ok: true } : { ok: false, reason: 'Registry write or synthetic landing admission failed', diff: JSON.stringify({ writes, results }) };
  },
}];
