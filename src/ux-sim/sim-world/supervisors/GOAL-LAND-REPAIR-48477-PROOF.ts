// GOAL-LAND-REPAIR-48477-PROOF — the landing contract scene of PR #48477 (no-receipt: goal clear persistence and restart):
// the strengthened goal-clear behaviour stays green on main, and the landing tick lands the repaired head
// only with a same-head green receipt (no-receipt and stale-head still refuse). Runs the cell scene itself (one proof · no copy).
import { LandWorld } from '../../land-graph-world.js';
import { simWorldScenarios as goalClear } from './GOAL-GOAL-CLEAR-AND-CROWN-GOAL-SWITCH-PROOF.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-48477-PROOF',
  title: 'Goal clear persistence and restart stay green and landing requires the repaired head receipt',
  async run(ctx) {
    const behaviour = await goalClear[0]!.run(ctx);
    if (!behaviour.ok) return behaviour;

    const world = new LandWorld(ctx.seed);
    try {
      const pr = world.add({
        number: 48477,
        files: [
          'src/ux-sim/sim-world/supervisors/GOAL-GOAL-CLEAR-AND-CROWN-GOAL-SWITCH-PROOF.ts',
          'src/ux-sim/sim-world/supervisors/GOAL-GOAL-CLEAR-AND-CROWN-GOAL-SWITCH-PROOF.sim.test.ts',
        ],
        receiptHead: undefined,
      });
      await world.tick();
      const refusal = world.lastClass(48477);
      if (refusal !== 'no-receipt' || world.merges.size) {
        return { ok: false, reason: 'Missing receipt did not block landing', diff: String(refusal) };
      }
      pr.receiptHead = '6324398c84bf87b5b38c8a3dc428b902e8e119e8';
      await world.tick();
      const stale = world.lastClass(48477);
      if (stale !== 'stale-head' || world.merges.size) {
        return { ok: false, reason: 'Old receipt did not block landing', diff: String(stale) };
      }
      pr.receiptHead = pr.head;
      await world.tick();
      const merges = world.merges.get(48477);
      ctx.recorder.event('goal-clear.landing', { refusal, stale, merges, violations: world.violations });
      return merges === 1 && !world.violations.length
        ? { ok: true }
        : { ok: false, reason: 'Same-head green receipt did not land once', diff: JSON.stringify(world.ledger()) };
    } finally { world.dispose(); }
  },
}];
