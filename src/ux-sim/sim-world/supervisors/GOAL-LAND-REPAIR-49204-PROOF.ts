import { LandWorld } from '../../land-graph-world.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { simWorldScenarios as placement } from './GATE-PLACEMENT-ONE-DOOR-LIVE-LOAD.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-49204-PROOF',
  title: 'Live gate placement survives the merge and only a matching green receipt lands',
  async run(ctx) {
    const result = await placement[0]!.run(ctx);
    if (!result.ok) return result;

    const world = new LandWorld(ctx.seed);
    try {
      const pr = world.add({
        number: 49204, receiptHead: undefined,
        files: ['src/ux-sim/sim-world/supervisors/GATE-PLACEMENT-ONE-DOOR-LIVE-LOAD.ts'],
      });
      for (const [receipt, expected] of [
        [undefined, 'no-receipt'],
        ['036f45b5b8efbeb7400b6f1d4d53e19789b6d0d8', 'stale-head'],
      ] as const) {
        pr.receiptHead = receipt;
        await world.tick();
        const refusal = world.lastClass(49204);
        ctx.recorder.event('landing.refusal', { refusal });
        if (refusal !== expected || world.merges.size) return simWorldFailure(JSON.stringify(world.ledger()));
      }
      pr.receiptHead = pr.head;
      await world.tick();
      const merges = world.merges.get(49204);
      ctx.recorder.event('landing.match', { merges, violations: world.violations });
      if (merges !== 1 || world.violations.length) return simWorldFailure(JSON.stringify(world.ledger()));
      return { ok: true };
    } finally { world.dispose(); }
  },
}];
