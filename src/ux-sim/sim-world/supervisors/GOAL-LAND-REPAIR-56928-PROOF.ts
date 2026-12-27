import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { LandWorld } from '../../land-graph-world.js';
import type { SimWorldScenario } from '../types.js';
import { simWorldScenarios as mailScenes } from './promise-kept-tc-mail-424015.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-56928-PROOF',
  title: 'PR 56928 checklist repair and same-head landing admission',
  async run(ctx) {
    const scene = mailScenes.find(s => s.id === 'PROMISE-KEPT-TC-MAIL-424015');
    if (!scene) return { ok: false, diff: 'Repaired TC mail scene missing' };
    const universeRoot = join(ctx.universeRoot, 'tc-mail');
    mkdirSync(universeRoot, { recursive: true });
    const replay = await scene.run({ ...ctx, universeRoot });
    if (!replay.ok) return replay;

    const world = new LandWorld(ctx.seed);
    try {
      const pr = world.add({ number: 56928, head: 'b'.repeat(40), receiptHead: 'a'.repeat(40),
        files: ['src/ux-sim/sim-world/supervisors/promise-kept-tc-mail-424015.ts'] });
      await world.tick();
      const stale = world.lastClass(pr.number);
      if (stale !== 'stale-head' || world.merges.size !== 0) return { ok: false, diff: `Stale receipt: ${stale}` };

      pr.receiptHead = pr.head;
      pr.focused = { pass: 0, fail: 1 };
      await world.tick();
      const red = world.lastClass(pr.number);
      if (red !== 'baseline-failing-focused' || world.merges.size !== 0) return { ok: false, diff: `Red receipt: ${red}` };

      pr.focused = { pass: 1, fail: 0 };
      world.hooks.landResult = () => ({ rc: 7, text: 'STOP merge rc=1' });
      await world.tick();
      const conflict = world.lastClass(pr.number);
      if (conflict !== 'merge-conflict' || world.merges.size !== 0) return { ok: false, diff: `Merge conflict: ${conflict}` };

      delete world.hooks.landResult;
      pr.head = 'c'.repeat(40);
      await world.tick();
      if (world.lastClass(pr.number) !== 'stale-head' || world.merges.size !== 0) return { ok: false, diff: 'Old receipt accepted for repaired head' };
      pr.receiptHead = pr.head;
      await world.tick();
      await world.tick();
      const merges = world.merges.get(pr.number);
      ctx.recorder.event('land.repair.56928', { stale, red, conflict, merges, violations: world.violations });
      return merges === 1 && world.violations.length === 0
        ? { ok: true }
        : { ok: false, diff: JSON.stringify(world.ledger()) };
    } finally {
      world.dispose();
    }
  },
}];
