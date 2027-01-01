import { Command } from 'commander';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { registerLandTrainCommand } from '../../../cli/land-train-cli.js';
import { tickLand, type PrInfo, type Receipt } from '../../../land-graph/land-graph.js';
import { simWorldScenarios as mainCheck } from './MAIN-CHECK-OUTLIVES-TRAIN-BLOCK.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-51553-PROOF',
  title: 'The merged train retains its main check and rejects conflict, red, and stale receipts',
  async run(ctx) {
    const land = new Command('land');
    registerLandTrainCommand(land);
    const commands = land.commands.find(c => c.name() === 'train')?.commands.map(c => c.name()) ?? [];
    if (!['must', 'serve', 'resolve', 'main-status'].every(name => commands.includes(name))) {
      return simWorldFailure('merged train commands missing', JSON.stringify(commands));
    }
    const check = await mainCheck[0]!.run(ctx);
    if (!check.ok) return check;

    const org = join(ctx.universeRoot, 'land-51553-org.yaml');
    writeFileSync(org, 'org:\n  duties:\n    landing: TC\n    veto: JUD\n');
    const oldHead = 'edbaa56d523ac73194084dfed420fa7e886c5b14';
    // Synthetic receipt and head test the decision path, not a real pregate or merge.
    const head = 'a'.repeat(40);
    const pr: PrInfo = { number: 51553, head, base: 'main', state: 'OPEN', draft: false,
      title: 'Repair main check', author: 'fixture', files: ['src/land-graph/train/main-refresh.ts'] };
    const landed: string[] = [], observed: string[] = [];
    for (const stage of ['conflict', 'stale', 'red', 'green']) {
      const receipt: Receipt = { head: stage === 'stale' ? oldHead : head, dir: ctx.universeRoot,
        rawDir: ctx.universeRoot, host: 'fixture', focused: ['main-check-outlives-train-block.sim.test.ts'],
        ...(stage === 'conflict' ? { red: { failure: 'MAIN_MERGE_CONFLICT', failed: [{ name: 'merge-main', exit: 1 }] } } : {}),
        ...(stage === 'red' ? { red: { failed: [{ name: 'changed-tsc', exit: 1 }] } } : {}) };
      const tick = await tickLand({
        now: () => new Date('2026-12-23T19:00:00Z'), stateRoot: join(ctx.universeRoot, `land-51553-${stage}`),
        mode: 'live', slots: 1, org: { path: org }, listPrs: async () => [pr], prNow: async () => pr,
        receipt: (_number, wanted) => receipt.head === wanted ? receipt : null,
        olderReceiptHead: () => stage === 'stale' ? oldHead : null,
        focused: () => ({ pass: 1, fail: 0 }), security: () => [],
        land: async (candidate, evidence) => { landed.push(`${candidate.number}@${evidence.head}`); return { rc: 0, text: 'synthetic merge' }; },
        post: () => {}, record: () => {},
      });
      const decision = tick.decisions[0];
      observed.push(tick.error ?? decision?.cls ?? decision?.action ?? 'no decision');
    }
    ctx.recorder.event('land.repair.51553', { observed, landed });
    return JSON.stringify(observed) === JSON.stringify(['merge-conflict', 'stale-head', 'pregate-red', 'land'])
      && JSON.stringify(landed) === JSON.stringify([`51553@${head}`])
      ? { ok: true } : simWorldFailure('landing decisions differed', JSON.stringify({ observed, landed }));
  },
}];
