// A simulated receipt demonstrates the landing decision, not a live receipt for the PR.
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { testEnv } from '../../../land-graph/smart-merge/tests-here.js';
import { LandWorld } from '../../land-graph-world.js';
import type { SimWorldScenario } from '../types.js';
import { simWorldScenarios as rooms } from './clash-type-check-room.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-56964-PROOF',
  title: 'Merged type room and main environment survive the landing receipt checks',
  async run(ctx) {
    const room = rooms.find(s => s.id === 'CLASH-TYPE-CHECK-ROOM');
    if (!room) return { ok: false, diff: 'Type room scenario missing' };
    const universeRoot = join(ctx.universeRoot, 'room');
    mkdirSync(universeRoot, { recursive: true });
    const result = await room.run({ ...ctx, universeRoot });
    if (!result.ok) return result;

    const previous = process.env.NODE_ENV;
    try {
      Reflect.deleteProperty(process.env, 'NODE_ENV');
      if (!Object.hasOwn(testEnv(), 'NODE_ENV')) return { ok: false, diff: 'Missing NODE_ENV property from main' };
    } finally {
      if (previous === undefined) Reflect.deleteProperty(process.env, 'NODE_ENV'); else Reflect.set(process.env, 'NODE_ENV', previous);
    }

    const world = new LandWorld(ctx.seed);
    try {
      const pr = world.add({ number: 56964, head: 'b'.repeat(40), files: ['src/land-graph/smart-merge/tests-here.ts'] });
      pr.receiptHead = undefined;
      await world.tick();
      if (world.lastClass(56964) !== 'no-receipt' || world.merges.size !== 0) return { ok: false, diff: 'Missing receipt was not refused' };
      pr.receiptHead = 'a'.repeat(40);
      await world.tick();
      if (world.lastClass(56964) !== 'stale-head' || world.merges.size !== 0) return { ok: false, diff: 'Stale receipt was not refused' };
      pr.receiptHead = pr.head;
      pr.focused = { pass: 0, fail: 1 };
      await world.tick();
      if (world.lastClass(56964) !== 'baseline-failing-focused' || world.merges.size !== 0) return { ok: false, diff: 'Red receipt was not refused' };
      pr.focused = { pass: 1, fail: 0 };
      world.hooks.landResult = () => ({ rc: 7, text: 'STOP merge rc=1' });
      await world.tick();
      if (world.lastClass(56964) !== 'merge-conflict' || world.merges.size !== 0) return { ok: false, diff: 'Conflict was not refused' };
      delete world.hooks.landResult;
      pr.head = 'c'.repeat(40);
      await world.tick();
      if (world.lastClass(56964) !== 'stale-head' || world.merges.size !== 0) return { ok: false, diff: 'Receipt for the previous head was accepted' };
      pr.receiptHead = pr.head;
      await world.tick();
      await world.tick();
      if (world.merges.get(56964) !== 1 || world.violations.length !== 0) return { ok: false, diff: JSON.stringify(world.ledger()) };
      ctx.recorder.event('land.repair.56964', { merges: world.merges.get(56964) });
      return { ok: true };
    } finally { world.dispose(); }
  },
}];
