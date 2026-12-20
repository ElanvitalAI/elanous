import { LandWorld } from '../../land-graph-world.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { simWorldScenarios as rotation } from './MISSION-BODY-ROTATE-ON-NO-PROGRESS.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-48528-PROOF',
  title: 'Verify mission rotation and require a passing receipt for the repaired head',
  async run(ctx) {
    const result = await rotation[0]!.run(ctx);
    if (!result.ok) return result;
    const head = 'b'.repeat(40);
    for (const [receiptHead, fail, conflict, expected] of [
      ['a'.repeat(40), 0, false, 'stale-head'],
      [head, 1, false, 'baseline-failing-focused'],
      [head, 0, true, 'merge-conflict'],
      [head, 0, false, 'landed'],
    ] as const) {
      const world = new LandWorld(ctx.seed, {
        landResult: () => conflict ? { rc: 7, text: 'STOP merge rc=1' } : null,
      });
      try {
        world.add({ number: 48528, head, receiptHead, focused: { pass: 1, fail } });
        await world.tick();
        const actual = world.merges.has(48528) ? 'landed' : world.lastClass(48528);
        ctx.recorder.event('land-repair.receipt', { head, receiptHead, fail, conflict, actual });
        if (actual !== expected) return simWorldFailure(String(actual), expected);
      } finally {
        world.dispose();
      }
    }
    return { ok: true };
  },
}];
