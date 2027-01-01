import { join } from 'node:path';
import { LandWorld } from '../../land-graph-world.js';
import { runRailAsksAfterRollbackProof } from './GOAL-FLEET-CANARY-AFTER-RAIL-PROOF.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-58963-PROOF',
  title: 'Rollback assertions survive the merge and landing requires the repaired head',
  async run(ctx) {
    const rollback = await runRailAsksAfterRollbackProof(join(ctx.universeRoot, 'rollback'), ctx.recorder);
    if (rollback.failures.length) return { ok: false, diff: rollback.failures.join('; ') };
    const world = new LandWorld(ctx.seed);
    try {
      const pr = world.add({ number: 58963, head: 'a'.repeat(40), receiptHead: 'b'.repeat(40),
        files: ['src/ux-sim/sim-world/supervisors/GOAL-FLEET-CANARY-AFTER-RAIL-PROOF.ts'] });
      await world.tick();
      if (world.lastClass(pr.number) !== 'stale-head' || world.merges.size !== 0)
        return { ok: false, diff: 'A stale receipt was accepted' };
      pr.receiptHead = pr.head;
      pr.judHold = 'review failed';
      await world.tick();
      if (world.merges.size !== 0) return { ok: false, diff: 'A review hold was ignored' };
      delete pr.judHold;
      await world.tick();
      await world.tick();
      const merges = world.merges.get(pr.number);
      ctx.recorder.event('land-repair-58963', { merges, violations: world.violations });
      return merges === 1 && world.violations.length === 0 ? { ok: true } : { ok: false, diff: JSON.stringify(world.ledger()) };
    } finally { world.dispose(); }
  },
}];
