import { LandWorld } from '../../land-graph-world.js';
import { simWorldScenarios as rateLimit } from './GOAL-GH-SECONDARY-RATE-LIMIT-1218-PROOF.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-49102-PROOF',
  title: 'The GitHub cooldown proof remains green and landing requires a same-head receipt',
  async run(ctx) {
    const behaviour = await rateLimit[0]!.run(ctx);
    if (!behaviour.ok) return behaviour;
    const world = new LandWorld(ctx.seed);
    try {
      const pr = world.add({
        number: 49102,
        files: ['src/ux-sim/sim-world/supervisors/GOAL-GH-SECONDARY-RATE-LIMIT-1218-PROOF.ts'],
        receiptHead: undefined,
      });
      await world.tick();
      const missing = world.lastClass(49102);
      if (missing !== 'no-receipt' || world.merges.size) {
        return { ok: false, reason: 'Missing receipt did not block landing', diff: String(missing) };
      }
      pr.receiptHead = '9bda6d27defb5008fa6ca8d0e8810129c66199ba';
      await world.tick();
      const stale = world.lastClass(49102);
      if (stale !== 'stale-head' || world.merges.size) {
        return { ok: false, reason: 'Old receipt did not block landing', diff: String(stale) };
      }
      pr.receiptHead = pr.head;
      await world.tick();
      const merges = world.merges.get(49102);
      ctx.recorder.event('gh-cooldown.landing', { missing, stale, merges, violations: world.violations });
      return merges === 1 && !world.violations.length
        ? { ok: true }
        : { ok: false, reason: 'Same-head green receipt did not land once', diff: JSON.stringify(world.ledger()) };
    } finally { world.dispose(); }
  },
}];
