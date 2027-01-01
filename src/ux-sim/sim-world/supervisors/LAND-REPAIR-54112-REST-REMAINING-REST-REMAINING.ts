import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { tickLand, type PrInfo, type Receipt } from '../../../land-graph/land-graph.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { smartMergeV2Scenario } from './smart-merge-v2.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LAND-REPAIR-54112-REST-REMAINING-REST-REMAINING',
  title: 'Merged changes and same-head pregate govern landing',
  async run(ctx) {
    // Exercise the existing real GitWorld merge scenario, including concurrent main changes.
    const merge = await smartMergeV2Scenario.run({ ...ctx, engine: 'graph' });
    if (!merge.ok) return merge;
    const head = 'b'.repeat(40);
    const pr: PrInfo = { number: 54112, head, base: 'main', draft: false, state: 'OPEN', title: 'Synthetic repair', author: 'fixture', files: ['src/fixture.ts'] };
    const green: Receipt = { dir: ctx.universeRoot, rawDir: ctx.universeRoot, head, host: 'fixture', focused: ['src/fixture.test.ts'], focusedExit: 0 };
    const attempts: string[] = [];
    for (const [name, receipt] of [['missing', null], ['stale', { ...green, head: 'a'.repeat(40) }], ['green', green]] as const) {
      const stateRoot = join(ctx.universeRoot, name);
      mkdirSync(stateRoot, { recursive: true });
      const result = await tickLand({
        stateRoot, now: () => new Date('2026-12-24T00:00:00Z'), mode: 'live', synthetic: true, slots: 1,
        listPrs: async () => [pr], prNow: async () => pr, receipt: () => receipt,
        olderReceiptHead: () => null, focused: () => ({ pass: 1, fail: 0 }), security: () => [],
        land: async () => { attempts.push(name); return { rc: 0, text: '' }; }, post: () => {}, record: () => {},
      });
      if (result.error) return simWorldFailure(result.error, `${name} tick failed`);
    }
    ctx.recorder.event('land.repair.54112.synthetic', { attempts });
    if (attempts.join(',') !== 'green') return simWorldFailure(JSON.stringify(attempts), 'Only a same-head green receipt may land');
    return { ok: true };
  },
}];
