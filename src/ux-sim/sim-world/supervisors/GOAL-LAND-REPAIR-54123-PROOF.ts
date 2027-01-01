import { join } from 'node:path';
import { LandWorld } from '../../land-graph-world.js';
import { createLedger, simWorldScenarios as ledgerScenes } from '../elan-organ/build-sim-device.js';
import { simWorldScenarios as handoffScenes } from '../elan-organ/execute-l3-handoff.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-54123-PROOF',
  title: 'Merged organ paths and same-head landing for PR 54123',
  async run(ctx) {
    const db = createLedger(join(ctx.universeRoot, 'organ-ledger'));
    try {
      for (const scene of ledgerScenes) {
        const result = await scene.run({ ...ctx, device: <T>(id: string): T => {
          if (id !== 'elan-organ') throw new Error(`Unexpected device: ${id}`);
          return db as T;
        } });
        if (!result.ok) return result;
      }
    } finally { db.close(); }
    for (const id of ['GOAL-SUBAGENT-VERB-EXECUTE-L3-HANDOFF-PROOF', 'SUBAGENT-EXECUTE-L1-REPAIR',
      'SUBAGENT-EXECUTE-REPAIR-EXHAUSTED', 'SUBAGENT-EXECUTE-MISSING-RECEIPT-REPAIR', 'SUBAGENT-EXECUTE-CORRUPT-RECEIPT-REPAIR']) {
      const scene = handoffScenes.find(row => row.id === id);
      if (!scene) return { ok: false, diff: `Missing handoff scene ${id}` };
      const result = await scene.run(ctx);
      if (!result.ok) return result;
    }

    const conflict = new LandWorld(ctx.seed, { landResult: () => ({ rc: 7, text: 'STOP merge rc=1' }) });
    try {
      conflict.add({ number: 54123 });
      await conflict.tick();
      if (conflict.lastClass(54123) !== 'merge-conflict' || conflict.merges.size !== 0)
        return { ok: false, diff: `Conflict was not refused: ${conflict.lastClass(54123)}` };
    } finally { conflict.dispose(); }

    const world = new LandWorld(ctx.seed);
    try {
      const pr = world.add({ number: 54123, head: '4b1ef06888c03b2b014eb9e033c0ae4d4a037f91',
        receiptHead: '2d89a4b9f38546071b601ab1ea13c93144685efe' });
      await world.tick();
      if (world.lastClass(54123) !== 'stale-head' || world.merges.size !== 0)
        return { ok: false, diff: `Stale receipt was not refused: ${world.lastClass(54123)}` };
      pr.receiptHead = pr.head;
      pr.focused = { pass: 1, fail: 1 };
      await world.tick();
      if (world.merges.size !== 0) return { ok: false, diff: 'A failing receipt landed' };
      pr.focused = { pass: 1, fail: 0 };
      await world.tick();
      await world.tick();
      const merges = world.merges.get(54123);
      ctx.recorder.event('land.repair.54123', { merges, violations: world.violations });
      return merges === 1 && world.violations.length === 0
        ? { ok: true } : { ok: false, diff: `Expected one same-head landing: ${JSON.stringify(world.ledger())}` };
    } finally { world.dispose(); }
  },
}];
