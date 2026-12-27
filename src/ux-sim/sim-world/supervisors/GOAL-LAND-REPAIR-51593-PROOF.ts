import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { tickLand, type PrInfo, type Receipt } from '../../../land-graph/land-graph.js';
import { simWorldScenarios as standing } from '../land/win-real-machine-standing-executor.js';
import { simWorldScenarios as backoff } from './GOAL-BACKOFF-EMPTY-HOSTS-KPI-FU-PROOF.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-51593-PROOF',
  title: 'Windows runner behavior survives the merge and landing requires a green receipt for the same head',
  async run(ctx) {
    for (const [name, scenes] of [['standing', standing], ['backoff', backoff]] as const) {
      const universeRoot = join(ctx.universeRoot, name);
      mkdirSync(universeRoot, { recursive: true });
      const result = await scenes[0]!.run({ ...ctx, universeRoot });
      if (!result.ok) return result;
    }
    // Synthetic heads and receipts exercise the landing decision; they do not claim a real pregate ran.
    const head = 'a'.repeat(40), oldHead = 'b'.repeat(40);
    const pr: PrInfo = { number: 51593, head, base: 'main', state: 'OPEN', draft: false,
      title: 'Windows runner merge repair', author: 'fixture', files: ['src/land-graph/win-receipt-runner.ts'] };
    const observed: string[] = [], landed: string[] = [];
    for (const stage of ['conflict', 'stale', 'red', 'green'] as const) {
      const receipt: Receipt = { head: stage === 'stale' ? oldHead : head, dir: ctx.universeRoot,
        rawDir: ctx.universeRoot, host: 'fixture', focused: ['win-receipt-runner.test.ts'],
        ...(stage === 'conflict' ? { red: { failure: 'MAIN_MERGE_CONFLICT', failed: [{ name: 'merge-main', exit: 1 }] } } : {}),
        ...(stage === 'red' ? { red: { failed: [{ name: 'changed-tsc', exit: 1 }] } } : {}) };
      const tick = await tickLand({
        now: () => new Date('2026-12-26T00:00:00Z'), stateRoot: join(ctx.universeRoot, stage), mode: 'shadow', slots: 1,
        listPrs: async () => [pr], prNow: async () => pr,
        receipt: (number, wanted) => number === 51593 && receipt.head === wanted ? receipt : null,
        olderReceiptHead: () => stage === 'stale' ? oldHead : null,
        focused: () => ({ pass: 1, fail: 0 }), security: () => [],
        land: async () => { landed.push(stage); return { rc: 0, text: 'merged' }; }, post: () => {}, record: () => {},
      });
      observed.push(tick.error ?? tick.decisions[0]?.cls ?? tick.decisions[0]?.action ?? 'no decision');
      if (stage === 'green' && tick.decisions[0]?.head !== head) return simWorldFailure(String(tick.decisions[0]?.head), 'wrong landing head');
    }
    ctx.recorder.event('land.repair.51593', { observed, landed });
    return JSON.stringify(observed) === JSON.stringify(['merge-conflict', 'stale-head', 'pregate-red', 'land']) && landed.length === 0
      ? { ok: true } : simWorldFailure(JSON.stringify({ observed, landed }), 'landing decision');
  },
}];
