import { LandWorld } from '../../land-graph-world.js';
import { simWorldScenarios as workerWatch } from '../loop-agent/worker-watch.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-46648-PROOF',
  title: 'Run-doctor suppresses overlapping restarts and landing requires the repaired head receipt',
  async run(ctx) {
    const workers = await workerWatch[0]!.run(ctx);
    if (!workers.ok) return workers;

    const world = new LandWorld(ctx.seed);
    try {
      const pr = world.add({
        number: 46648, files: ['src/loop-agent/v3/worker-watch-kind.ts'],
        receiptHead: undefined,
      });
      await world.tick();
      const refusal = world.lastClass(46648);
      if (refusal !== 'no-receipt' || world.merges.size) {
        return { ok: false, reason: 'Missing receipt did not block landing', diff: String(refusal) };
      }
      pr.receiptHead = 'd87c4714d936798bebe58950ad3975ab49a75794';
      await world.tick();
      const stale = world.lastClass(46648);
      if (stale !== 'stale-head' || world.merges.size) {
        return { ok: false, reason: 'Old receipt did not block landing', diff: String(stale) };
      }
      pr.receiptHead = pr.head;
      await world.tick();
      const merges = world.merges.get(46648);
      ctx.recorder.event('worker-watch.landing', { refusal, stale, merges, violations: world.violations });
      return merges === 1 && !world.violations.length
        ? { ok: true }
        : { ok: false, reason: 'Same-head green receipt did not land once', diff: JSON.stringify(world.ledger()) };
    } finally { world.dispose(); }
  },
}];
