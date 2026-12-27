import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { LandWorld } from '../../land-graph-world.js';
import { simWorldScenarios as priorScenarios } from './LAND-REPAIR-54889-REST-REMAINING.js';
import type { SimWorldScenario } from '../types.js';

const repo = resolve(import.meta.dir, '../../../..');
const prFiles = [
  'src/ux-sim/sim-world/supervisors/LAND-REPAIR-54889-REST-REMAINING.ts',
  'src/ux-sim/sim-world/supervisors/land-repair-54889-rest-remaining.test.ts',
] as const;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-56242-PROOF',
  title: 'Merged #56242 keeps #54889 recovery proof green without conflict markers and requires a same-head receipt',
  async run(ctx) {
    for (const rel of prFiles) {
      const text = readFileSync(join(repo, rel), 'utf8');
      if (/^(<{7}|={7}|>{7})/m.test(text)) return { ok: false, diff: `Conflict markers found in ${rel}` };
    }
    const prior = await priorScenarios[0]!.run(ctx);
    if (!prior.ok) return prior;
    const world = new LandWorld(ctx.seed);
    try {
      const pr = world.add({ number: 56242, files: [...prFiles], receiptHead: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb' });
      await world.tick();
      if (world.lastClass(56242) !== 'stale-head' || world.merges.size) return { ok: false, diff: 'Stale receipt was accepted' };
      delete pr.receiptHead;
      await world.tick();
      if (world.lastClass(56242) !== 'no-receipt' || world.merges.size) return { ok: false, diff: 'Missing receipt was accepted' };
      pr.receiptHead = pr.head;
      pr.focused = { pass: 5, fail: 1 };
      await world.tick();
      if (world.lastClass(56242) !== 'baseline-failing-focused' || world.merges.size) return { ok: false, diff: 'Failed focused test was accepted' };
      pr.focused = { pass: 6, fail: 0 };
      await world.tick();
      ctx.recorder.event('land-repair-56242', { merges: world.merges.get(56242), violations: world.violations });
      return world.merges.get(56242) === 1 && !world.violations.length ? { ok: true } : { ok: false, diff: JSON.stringify(world.ledger()) };
    } finally { world.dispose(); }
  },
}];
