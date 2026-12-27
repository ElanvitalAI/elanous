import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tickLand, type PrInfo, type Receipt } from '../../../land-graph/land-graph.js';
import type { SimWorldScenario } from '../types.js';

const OLD_HEAD = 'd8276c93f8af1bf6d368ea636d036d34fb5b09fd';
const REPAIRED_HEAD = 'c1df7452e5a078cb72bdaee61f10ff3eb979cba8';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-57615-PROOF',
  title: 'PR 57615 rejects main conflicts, stale and red receipts before landing its repaired head once',
  async run(ctx) {
    const org = join(ctx.universeRoot, 'land-57615-org.yaml');
    writeFileSync(org, 'org:\n  duties:\n    landing: TC\n    veto: JUD\n');
    const pr: PrInfo = {
      number: 57615, head: REPAIRED_HEAD, base: 'main', state: 'OPEN', draft: false,
      title: 'repair review placement SIGTERM wait', author: 'fixture',
      files: ['src/agent-substrate/review-placement.ts', 'src/agent-substrate/review-brain-per-host.sim.test.ts'],
    };
    const landed: string[] = [];
    const observed: string[] = [];
    const run = async (stage: 'conflict' | 'stale' | 'red' | 'green') => {
      const receipt: Receipt = {
        head: stage === 'stale' ? OLD_HEAD : REPAIRED_HEAD,
        dir: ctx.universeRoot, rawDir: ctx.universeRoot, host: 'fixture', focused: ['review-brain-per-host.sim.test.ts'],
        ...(stage === 'conflict' ? { red: { failed: [{ name: 'merge-main', exit: 1 }] } } : {}),
        ...(stage === 'red' ? { red: { failed: [{ name: 'changed-tsc', exit: 1 }] } } : {}),
      };
      const tick = await tickLand({
        now: () => new Date('2026-12-26T04:00:00Z'), stateRoot: join(ctx.universeRoot, `land-57615-${stage}`),
        mode: 'live', slots: 1, org: { path: org }, listPrs: async () => [pr], prNow: async () => pr,
        receipt: (_number, wanted) => receipt.head === wanted ? receipt : null,
        olderReceiptHead: (_number, wanted) => stage === 'stale' && wanted === REPAIRED_HEAD ? OLD_HEAD : null,
        focused: () => ({ pass: 1, fail: 0 }), security: () => [],
        land: async (candidate, evidence) => { landed.push(`${candidate.number}@${evidence.head}`); return { rc: 0, text: 'merged' }; },
        post: () => {}, record: () => {},
      });
      const decision = tick.decisions[0];
      observed.push(tick.error ?? decision?.cls ?? decision?.action ?? 'no decision');
    };

    await run('conflict');
    await run('stale');
    await run('red');
    await run('green');
    ctx.recorder.event('land.repair.57615', { observed, landed });
    return JSON.stringify(observed) === JSON.stringify(['merge-conflict', 'stale-head', 'pregate-red', 'land'])
      && JSON.stringify(landed) === JSON.stringify(['57615@c1df7452e5a078cb72bdaee61f10ff3eb979cba8'])
      ? { ok: true } : { ok: false, diff: JSON.stringify({ observed, landed }) };
  },
}];
