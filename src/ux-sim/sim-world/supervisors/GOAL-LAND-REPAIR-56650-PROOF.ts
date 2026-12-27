// Simulated receipts test landing decisions; they do not establish a live pregate result.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { LandWorld } from '../../land-graph-world.js';
import { simWorldScenarios as weeklyLessonGraphScenes } from '../graph/elan-ask-run-b616cbcb-80bb-4023-9532-fe6925869d64-6-rest-e1.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-56650-PROOF',
  title: 'PR #56650 state-dir provenance repair passes and lands only with a green receipt for the current head',
  async run(ctx) {
    const graphScenePath = resolve('src/ux-sim/sim-world/graph/elan-ask-run-b616cbcb-80bb-4023-9532-fe6925869d64-6-rest-e1.ts');
    const graphSceneSource = readFileSync(graphScenePath, 'utf8');
    if (
      /ELANOUS_STATE_DIR:\s*(?!process\.env\.)[A-Za-z_$'"`]/u.test(graphSceneSource) &&
      !graphSceneSource.includes('ELANOUS_STATE_DIR_SOURCE')
    ) {
      return { ok: false, diff: 'Missing ELANOUS_STATE_DIR_SOURCE alongside child ELANOUS_STATE_DIR' };
    }

    const graphProof = await weeklyLessonGraphScenes[0]!.run({
      ...ctx,
      universeRoot: `${ctx.universeRoot}/weekly-lesson-graph`,
    });
    if (!graphProof.ok) return graphProof;

    const world = new LandWorld(ctx.seed);
    try {
      const pr = world.add({
        number: 56650,
        head: 'a'.repeat(40),
        receiptHead: 'b'.repeat(40),
        files: [
          'graphs/demo/persona-teacher/weekly-lesson.test.ts',
          'src/ux-sim/sim-world/graph/elan-ask-run-b616cbcb-80bb-4023-9532-fe6925869d64-6-rest-e1.ts',
        ],
      });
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
      if (world.lastClass(pr.number) !== 'stale-head' || world.merges.size) {
        return { ok: false, diff: 'Old receipt accepted for new head' };
      }
      pr.receiptHead = pr.head;
      await world.tick();
      await world.tick();
      const merges = world.merges.get(pr.number);
      ctx.recorder.event('land.repair.56650', { stale, red, conflict, merges, violations: world.violations });
      return merges === 1 && !world.violations.length ? { ok: true } : { ok: false, diff: JSON.stringify(world.ledger()) };
    } finally {
      world.dispose();
    }
  },
}];
