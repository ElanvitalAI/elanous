// Simulated landing receipts do not establish a live pregate result.
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { LandWorld } from '../../land-graph-world.js';
import type { SimWorldScenario } from '../types.js';
import { simWorldScenarios as relayScenes } from './OP-ELAN-DECIDES-FIRST.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-52238-PROOF',
  title: 'PR 52238 ratchet repair and same-head landing admission',
  async run(ctx) {
    const scene = relayScenes.find(s => s.id === 'OP-ELAN-DECIDES-FIRST');
    if (!scene) return { ok: false, diff: 'Repaired OP-ELAN-DECIDES-FIRST scene missing' };
    const universeRoot = join(ctx.universeRoot, 'OP-ELAN-DECIDES-FIRST');
    mkdirSync(universeRoot, { recursive: true });
    const replay = await scene.run({ ...ctx, universeRoot });
    if (!replay.ok) return replay;

    const world = new LandWorld(ctx.seed);
    try {
      const pr = world.add({
        number: 52238,
        head: 'b'.repeat(40),
        receiptHead: 'a'.repeat(40),
        files: [
          'src/ux-sim/sim-world/supervisors/OP-ELAN-DECIDES-FIRST.sim.test.ts',
          'src/ux-sim/sim-world/supervisors/OP-ELAN-DECIDES-FIRST.ts',
        ],
      });
      await world.tick();
      const stale = world.lastClass(pr.number);
      if (stale !== 'stale-head' || world.merges.size !== 0) {
        return { ok: false, diff: `Expected stale-head, got ${stale}` };
      }

      pr.receiptHead = pr.head;
      pr.focused = { pass: 0, fail: 1 };
      await world.tick();
      const red = world.lastClass(pr.number);
      if (red !== 'baseline-failing-focused' || world.merges.size !== 0) {
        return { ok: false, diff: `Expected baseline-failing-focused, got ${red}` };
      }

      pr.focused = { pass: 1, fail: 0 };
      world.hooks.landResult = () => ({ rc: 7, text: 'STOP merge rc=1' });
      await world.tick();
      const conflict = world.lastClass(pr.number);
      if (conflict !== 'merge-conflict' || world.merges.size !== 0) {
        return { ok: false, diff: `Expected merge-conflict, got ${conflict}` };
      }

      delete world.hooks.landResult;
      pr.head = 'c'.repeat(40);
      await world.tick();
      if (world.lastClass(pr.number) !== 'stale-head' || world.merges.size !== 0) {
        return { ok: false, diff: 'Old receipt accepted for repaired head' };
      }

      pr.receiptHead = pr.head;
      await world.tick();
      await world.tick();
      const merges = world.merges.get(pr.number);
      ctx.recorder.event('land.repair.52238', { stale, red, conflict, merges, violations: world.violations });
      return merges === 1 && world.violations.length === 0
        ? { ok: true }
        : { ok: false, diff: JSON.stringify(world.ledger()) };
    } finally {
      world.dispose();
    }
  },
}];
