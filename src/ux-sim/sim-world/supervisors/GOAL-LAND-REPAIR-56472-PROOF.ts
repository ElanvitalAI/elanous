import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { tickLand, type PrInfo, type Receipt } from '../../../land-graph/land-graph.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { smartMergeV2Scenario } from './smart-merge-v2.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-56472-PROOF',
  title: 'PR #56472 merged head with both sides kept lands only on a green same-head receipt',
  async run(ctx) {
    // C1 + E1: exercise real GitWorld merge with concurrent main changes so merged definitions stay conflict-free and green.
    const merge = await smartMergeV2Scenario.run({ ...ctx, engine: 'graph' });
    if (!merge.ok) return merge;

    const head = '706c9a6c87c226ae221322478bb906650e62894b';
    const staleHead = 'c750f15057d6e9324cbf7c509835f59d13ec3839';
    const pr: PrInfo = {
      number: 56472,
      head,
      base: 'main',
      draft: false,
      state: 'OPEN',
      title: 'Repair PR #56472: merge origin/main keeping both sides in first-run-win-native.ts',
      author: 'fixture',
      files: ['apps/desktop/src/first-run-win-native.ts'],
    };
    const green: Receipt = {
      dir: ctx.universeRoot,
      rawDir: ctx.universeRoot,
      head,
      host: 'fixture',
      focused: ['apps/desktop/src/first-run-win-native.test.ts'],
      focusedExit: 0,
    };

    const attempts: string[] = [];
    for (const [name, receipt] of [
      ['missing', null],
      ['stale', { ...green, head: staleHead }],
      ['green', green],
    ] as const) {
      const stateRoot = join(ctx.universeRoot, name);
      mkdirSync(stateRoot, { recursive: true });
      const result = await tickLand({
        stateRoot,
        now: () => new Date('2026-12-25T03:00:00Z'),
        mode: 'live',
        synthetic: true,
        slots: 1,
        listPrs: async () => [pr],
        prNow: async () => pr,
        receipt: () => receipt,
        olderReceiptHead: () => null,
        focused: () => ({ pass: 1, fail: 0 }),
        security: () => [],
        land: async () => {
          attempts.push(name);
          return { rc: 0, text: '' };
        },
        post: () => {},
        record: () => {},
      });
      if (result.error) return simWorldFailure(result.error, `${name} tick failed`);
    }

    ctx.recorder.event('goal.land.repair.56472.proof', { attempts });
    if (attempts.join(',') !== 'green') {
      return simWorldFailure(JSON.stringify(attempts), 'Only a same-head green receipt may land');
    }
    return { ok: true };
  },
}];
