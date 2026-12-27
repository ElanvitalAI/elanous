import { decide, type Facts } from '../../../land-graph/land-graph.js';
import { LandWorld } from '../../land-graph-world.js';
import { simWorldScenarios as resultCard } from './GOAL-RTCU-TELEGRAM-RESULT-CARD-PROOF.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-53634-PROOF',
  title: 'Result-card repair and same-head landing admission',
  async run(ctx) {
    // Exercise the merged scene, including both present and away delivery paths.
    const behaviour = await resultCard[0]!.run(ctx);
    if (!behaviour.ok) return behaviour;

    const world = new LandWorld(ctx.seed);
    try {
      const pr = world.add({ number: 53634, files: ['src/rtcu/output-first-card.ts'], receiptHead: undefined });
      const receipt = { dir: ctx.universeRoot, rawDir: ctx.universeRoot, head: pr.head, host: 'fixture', focused: ['result-card.test.ts'] };
      const facts: Facts = { pr, receipt, olderReceiptHead: null, focused: { pass: 1, fail: 0 }, hold: null, security: [], landedBefore: false };
      const conflict = decide({ ...facts, receipt: { ...receipt, red: { failed: [{ name: 'merge-main', exit: 1 }] } } });
      const red = decide({ ...facts, receipt: { ...receipt, red: { failed: [{ name: 'rules', exit: 1 }] } } });
      if (conflict.cls !== 'merge-conflict' || red.cls !== 'pregate-red')
        return { ok: false, reason: 'Red or conflicting pregate was not refused', diff: JSON.stringify({ conflict, red }) };

      await world.tick();
      const missing = world.lastClass(53634);
      if (missing !== 'no-receipt' || world.merges.size !== 0)
        return { ok: false, reason: 'Missing receipt did not block landing', diff: String(missing) };
      pr.receiptHead = '0a832d4440d1df2e262d9a5f3857168779045535';
      await world.tick();
      const stale = world.lastClass(53634);
      if (stale !== 'stale-head' || world.merges.size !== 0)
        return { ok: false, reason: 'Old receipt did not block landing', diff: String(stale) };
      pr.receiptHead = pr.head;
      await world.tick();
      await world.tick();
      const merges = world.merges.get(53634);
      ctx.recorder.event('land.repair.53634', { conflict: conflict.cls, red: red.cls, missing, stale, merges });
      return merges === 1 && world.violations.length === 0
        ? { ok: true }
        : { ok: false, reason: 'Same-head green receipt did not land exactly once', diff: JSON.stringify(world.ledger()) };
    } finally { world.dispose(); }
  },
}];
