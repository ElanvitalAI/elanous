import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tickLand, type PrInfo, type Receipt } from '../../../land-graph/land-graph.js';
import { simWorldScenarios as behavior } from './CEO-ORDER-RC-NULL-IS-FAILURE.js';
import type { SimWorldScenario } from '../types.js';

/** The land supervisor must reject a conflicted/red receipt and accept only a green receipt for the repaired head. */
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-50817-PROOF',
  title: 'The repaired no-receipt order survives main and lands only with a same-head green receipt',
  async run(ctx) {
    const scene = await behavior[0]!.run(ctx);
    if (!scene.ok) return scene;
    const org = join(ctx.universeRoot, 'land-50817-org.yaml');
    writeFileSync(org, 'org:\n  duties:\n    landing: TC\n    veto: JUD\n');
    const head = 'b'.repeat(40);
    const pr: PrInfo = { number: 50817, head, base: 'main', state: 'OPEN', draft: false,
      title: 'An order nobody received is a failure and is sent again the same way', author: 'fixture',
      files: ['src/kit/op-mandate/live.ts', 'src/kit/op-mandate/live-tick.test.ts'] };
    const landed: string[] = [];
    const observed: string[] = [];
    for (const stage of ['conflict', 'red', 'green']) {
      const receipt: Receipt = { head, dir: ctx.universeRoot, rawDir: ctx.universeRoot, host: 'fixture', focused: ['live-tick.test.ts'],
        ...(stage === 'conflict' ? { red: { failure: 'MAIN_MERGE_CONFLICT', failed: [{ name: 'merge-main', exit: 1 }] } } : {}),
        ...(stage === 'red' ? { red: { failed: [{ name: 'changed-tsc', exit: 1 }] } } : {}) };
      const tick = await tickLand({
        now: () => new Date('2026-12-26T12:00:00Z'), stateRoot: join(ctx.universeRoot, `land-50817-${stage}`),
        mode: 'live', slots: 1, org: { path: org }, listPrs: async () => [pr], prNow: async () => pr,
        receipt: (_number, wanted) => receipt.head === wanted ? receipt : null,
        olderReceiptHead: () => null, focused: () => ({ pass: 41, fail: 0 }), security: () => [],
        land: async (candidate, evidence) => { landed.push(`${candidate.number}@${evidence.head}`); return { rc: 0, text: 'merged' }; },
        post: () => {}, record: () => {},
      });
      const decision = tick.decisions[0];
      observed.push(tick.error ?? decision?.cls ?? decision?.action ?? 'no decision');
    }
    ctx.recorder.event('land.repair.50817', { observed, landed });
    return JSON.stringify(observed) === JSON.stringify(['merge-conflict', 'pregate-red', 'land'])
      && JSON.stringify(landed) === JSON.stringify([`50817@${head}`])
      ? { ok: true } : { ok: false, diff: JSON.stringify({ observed, landed }) };
  },
}];
