import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { nodeFacts, nodeGuard, nodeLaunch, nodePrepare, type SpotDeps } from '../../../res-graphs/spot-workers.js';
import { spotWorld } from '../fleet/guardian-spot-workers.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SPOT-REGISTER-WAITS', title: 'A prepared spot waits for the busy fleet ledger',
  async run(ctx) {
    const w = spotWorld(ctx.universeRoot), lock = join(w.root, 'spot-workers/fleet.lock');
    let timer: ReturnType<typeof setTimeout> | undefined, smoked = 0;
    try {
      w.setPressure(true);
      const base = w.deps(), plain = base.spotAsync!.bind(base);
      const d: SpotDeps = { ...base, spotAsync: async (step, host, offer) => {
        const result = await plain(step, host, offer);
        if (step === 'smoke') { smoked++; writeFileSync(lock, ''); timer = setTimeout(() => rmSync(lock, { force: true }), 300); }
        return result;
      } };
      await nodeFacts(d); nodeGuard(d); await nodeLaunch(d);
      const result = await nodePrepare(d, 10), rows = w.fleet().workers;
      const observed = { outcome: result.outcome, states: rows.map(row => row.state), registered: Object.keys(w.registry).length, smoked, terminated: w.calls.filter(c => c.startsWith('terminate:')).length };
      ctx.recorder.event('spot.registration-after-contention', observed);
      return JSON.stringify(observed) === JSON.stringify({ outcome: 'ok', states: ['ready'], registered: 1, smoked: 1, terminated: 0 })
        ? { ok: true } : { ok: false, diff: `registration after contention: ${JSON.stringify(observed)}` };
    } finally { if (timer) clearTimeout(timer); rmSync(lock, { force: true }); w.restoreEnv(); }
  },
}];
