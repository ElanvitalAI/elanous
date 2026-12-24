import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tickLand, type PrInfo, type Receipt } from '../../../land-graph/land-graph.js';
import { simWorldScenarios as spot } from './GOAL-SPOT-DIRECT-BATCH-NO-HARVEST-PROOF.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-53627-PROOF',
  title: 'The spot scene survives the merge and the train requires a same-head green receipt',
  async run(ctx) {
    const scene = await spot[0]!.run(ctx);
    if (!scene.ok) return scene;
    const org = join(ctx.universeRoot, 'land-53627-org.yaml');
    writeFileSync(org, 'org:\n  duties:\n    landing: TC\n    veto: JUD\n');
    const oldHead = '8ed044f14d82046484313fd27c0498f23a409986';
    // Synthetic head: this simulation is not evidence that a real pregate ran.
    const head = 'a'.repeat(40);
    const pr: PrInfo = { number: 53627, head, base: 'main', state: 'OPEN', draft: false,
      title: 'Repair spot proof', author: 'fixture', files: ['src/ux-sim/sim-world/supervisors/GOAL-SPOT-DIRECT-BATCH-NO-HARVEST-PROOF.ts'] };
    const landed: string[] = [];
    const observed: string[] = [];
    for (const stage of ['conflict', 'stale', 'red', 'green']) {
      const receipt: Receipt = { head: stage === 'stale' ? oldHead : head, dir: ctx.universeRoot,
        rawDir: ctx.universeRoot, host: 'fixture', focused: ['spot-proof.test.ts'],
        ...(stage === 'conflict' ? { red: { failure: 'MAIN_MERGE_CONFLICT', failed: [{ name: 'merge-main', exit: 1 }] } } : {}),
        ...(stage === 'red' ? { red: { failed: [{ name: 'changed-tsc', exit: 1 }] } } : {}) };
      const tick = await tickLand({
        now: () => new Date('2026-12-23T19:00:00Z'), stateRoot: join(ctx.universeRoot, `land-53627-${stage}`),
        mode: 'live', slots: 1, org: { path: org }, listPrs: async () => [pr], prNow: async () => pr,
        receipt: (_number, wanted) => receipt.head === wanted ? receipt : null,
        olderReceiptHead: () => stage === 'stale' ? oldHead : null,
        focused: () => ({ pass: 1, fail: 0 }), security: () => [],
        land: async (candidate, evidence) => { landed.push(`${candidate.number}@${evidence.head}`); return { rc: 0, text: 'merged' }; },
        post: () => {}, record: () => {},
      });
      const decision = tick.decisions[0];
      observed.push(tick.error ?? decision?.cls ?? decision?.action ?? 'no decision');
    }
    ctx.recorder.event('land.repair.53627', { observed, landed });
    return JSON.stringify(observed) === JSON.stringify(['merge-conflict', 'stale-head', 'pregate-red', 'land'])
      && JSON.stringify(landed) === JSON.stringify([`53627@${head}`])
      ? { ok: true } : { ok: false, diff: JSON.stringify({ observed, landed }) };
  },
}];
