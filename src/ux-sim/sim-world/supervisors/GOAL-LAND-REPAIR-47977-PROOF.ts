import { LandWorld } from '../../land-graph-world.js';
import { simWorldScenarios as supervisor } from '../elan-organ/rtcu-elan-supervisor.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-47977-PROOF',
  title: 'Computer-use supervision passes and landing requires the repaired head receipt',
  async run(ctx) {
    const behaviour = await supervisor.find(scene => scene.id === 'RTCU-ELAN-ORGAN-SUPERVISOR')!.run(ctx);
    if (!behaviour.ok) return behaviour;

    let mainMoved = false;
    const world = new LandWorld(ctx.seed, {
      landResult: () => mainMoved ? { rc: 7, text: 'STOP merge rc=1' } : null,
    });
    try {
      const pr = world.add({
        number: 47977,
        files: ['src/ux-sim/sim-world/elan-organ/rtcu-elan-supervisor.ts'],
        head: 'b6b755fc4cd0a33a432844ec2ba770febd03786c',
        focused: { pass: 1, fail: 1 },
      });
      await world.tick();
      const red = world.lastClass(47977);
      if (red !== 'baseline-failing-focused' || world.merges.size) {
        return { ok: false, reason: 'Failing focused test did not block landing', diff: String(red) };
      }
      const oldHead = pr.head;
      pr.head = '00047977aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
      pr.receiptHead = undefined;
      pr.focused = { pass: 2, fail: 0 };
      await world.tick();
      const refusal = world.lastClass(47977);
      if (refusal !== 'no-receipt' || world.merges.size) {
        return { ok: false, reason: 'Missing receipt did not block landing', diff: String(refusal) };
      }
      pr.receiptHead = oldHead;
      await world.tick();
      const stale = world.lastClass(47977);
      if (stale !== 'stale-head' || world.merges.size) {
        return { ok: false, reason: 'Old receipt did not block landing', diff: String(stale) };
      }
      mainMoved = true;
      pr.receiptHead = pr.head;
      await world.tick();
      const conflict = world.lastClass(47977);
      if (conflict !== 'merge-conflict' || world.merges.size) {
        return { ok: false, reason: 'Conflict with main did not block landing', diff: String(conflict) };
      }
      mainMoved = false;
      pr.head = '00047977bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
      pr.focused = { pass: 1, fail: 1 };
      pr.receiptHead = pr.head;
      await world.tick();
      const postMergeRed = world.lastClass(47977);
      if (postMergeRed !== 'baseline-failing-focused' || world.merges.size) {
        return { ok: false, reason: 'Regression after merging main did not block landing', diff: String(postMergeRed) };
      }
      pr.head = '00047977cccccccccccccccccccccccccccccccc';
      pr.receiptHead = pr.head;
      pr.focused = { pass: 2, fail: 0 };
      await world.tick();
      const merges = world.merges.get(47977);
      ctx.recorder.event('rtcu-sup.landing', { red, refusal, stale, conflict, postMergeRed, merges, violations: world.violations });
      return merges === 1 && !world.violations.length
        ? { ok: true }
        : { ok: false, reason: 'Same-head green receipt did not land once', diff: JSON.stringify(world.ledger()) };
    } finally { world.dispose(); }
  },
}];
