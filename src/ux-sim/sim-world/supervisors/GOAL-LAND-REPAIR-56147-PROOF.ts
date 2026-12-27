// Simulated receipts test landing decisions; they do not establish a live pregate result.
import { runOpsValuesGate } from '../../../../scripts/ratchets/ops-values-yaml-only.js';
import { LandWorld } from '../../land-graph-world.js';
import { simWorldScenarios as railScenes } from './rail-cooldown-in-ops-values.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-56147-PROOF',
  title: 'The rail registry repair lands only with a green receipt for the current head',
  async run(ctx) {
    const gateMessages: string[] = [];
    const gate = runOpsValuesGate({ log: message => gateMessages.push(message), prBody: '' });
    if (gate !== 0) return { ok: false, diff: gateMessages.join('\n') };
    const rail = await railScenes[0]!.run(ctx);
    if (!rail.ok) return rail;

    const world = new LandWorld(ctx.seed);
    try {
      const pr = world.add({ number: 56147, head: 'a'.repeat(40), receiptHead: 'b'.repeat(40),
        files: ['graphs/policies/ops-values/rail-cooldown.yaml', 'src/loops/trigger-registry.ts'] });
      await world.tick();
      const stale = world.lastClass(pr.number);
      if (stale !== 'stale-head' || world.merges.size) return { ok: false, diff: `stale: ${stale}` };

      pr.receiptHead = pr.head;
      pr.focused = { pass: 0, fail: 1 };
      await world.tick();
      const red = world.lastClass(pr.number);
      if (red !== 'baseline-failing-focused' || world.merges.size) return { ok: false, diff: `red: ${red}` };

      pr.focused = { pass: 1, fail: 0 };
      world.hooks.landResult = () => ({ rc: 7, text: 'STOP merge rc=1' });
      await world.tick();
      const conflict = world.lastClass(pr.number);
      if (conflict !== 'merge-conflict' || world.merges.size) return { ok: false, diff: `conflict: ${conflict}` };

      delete world.hooks.landResult;
      pr.head = 'c'.repeat(40);
      await world.tick();
      if (world.lastClass(pr.number) !== 'stale-head' || world.merges.size) return { ok: false, diff: 'Old receipt accepted for new head' };
      pr.receiptHead = pr.head;
      await world.tick();
      await world.tick();
      const merges = world.merges.get(pr.number);
      ctx.recorder.event('land.repair.56147', { gate, stale, red, conflict, merges, violations: world.violations });
      return merges === 1 && !world.violations.length ? { ok: true } : { ok: false, diff: JSON.stringify(world.ledger()) };
    } finally { world.dispose(); }
  },
}];
