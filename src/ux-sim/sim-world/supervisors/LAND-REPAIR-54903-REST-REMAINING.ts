import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { tickLand, type PrInfo, type Receipt } from '../../../land-graph/land-graph.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { simWorldScenarios as priorProof } from '../fleet/GRID-GREEN-HQ-CHECKS.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LAND-REPAIR-54903-REST-REMAINING',
  title: 'Preserve grid recovery and require a same-head landing receipt',
  async run(ctx) {
    const prior = await priorProof[0]!.run(ctx);
    if (!prior.ok) return prior;
    const head = 'b'.repeat(40);
    const pr: PrInfo = { number: 54903, head, base: 'main', draft: false, state: 'OPEN', title: 'Synthetic repair', author: 'fixture', files: ['src/fixture.ts'] };
    const green: Receipt = { dir: ctx.universeRoot, rawDir: ctx.universeRoot, head, host: 'fixture', focused: ['src/fixture.test.ts'], focusedExit: 0 };
    const attempts: string[] = [];
    for (const [name, receipt] of [['missing', null], ['stale', { ...green, head: 'a'.repeat(40) }], ['failed', { ...green, focusedExit: 1 }], ['green', green]] as const) {
      const stateRoot = join(ctx.universeRoot, name);
      mkdirSync(stateRoot, { recursive: true });
      const result = await tickLand({
        stateRoot, now: () => new Date('2026-12-24T00:00:00Z'), mode: 'live', synthetic: true, slots: 1,
        listPrs: async () => [pr], prNow: async () => pr, receipt: () => receipt,
        olderReceiptHead: () => null, focused: r => r.focusedExit === 0 ? { pass: 1, fail: 0 } : { pass: 0, fail: 1 }, security: () => [],
        land: async () => { attempts.push(name); return { rc: 0, text: '' }; }, post: () => {}, record: () => {},
      });
      if (result.error) return simWorldFailure(result.error, `${name} tick failed`);
    }
    if (attempts.join(',') !== 'green') return simWorldFailure(JSON.stringify(attempts), 'Only a same-head green receipt may land');
    ctx.recorder.event('land.repair.54903.synthetic', { attempts });
    return { ok: true };
  },
}];
