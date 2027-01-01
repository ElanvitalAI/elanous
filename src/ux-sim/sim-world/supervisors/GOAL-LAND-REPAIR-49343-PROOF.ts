// Simulated receipts exercise admission; they are not evidence of a live PR receipt.
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { tickLand, type LandDeps, type PrInfo, type Receipt } from '../../../land-graph/land-graph.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { simWorldScenarios as pregateScenes } from './GOAL-PREGATE-RUNTIME-FROM-REPO-FINISH-PROOF.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-49343-PROOF',
  title: 'Pinned pregate survives the merge and landing requires a green receipt on the repaired head',
  async run(ctx) {
    const railPath = 'src/cli/rail-ledger-cli.ts';
    if (/^(?:<{7} |={7}$|>{7} )/m.test(ctx.readProduct(railPath))) {
      return simWorldFailure('Rail has unresolved merge markers', 'merge conflict');
    }
    const railRoot = join(ctx.universeRoot, 'rail');
    mkdirSync(railRoot, { recursive: true });
    const rail = await pregateScenes[0]!.run({ ...ctx, universeRoot: railRoot });
    if (!rail.ok) return rail;

    const head = 'b'.repeat(40), oldHead = 'a'.repeat(40);
    const pr: PrInfo = { number: 49343, head, title: 'Install pinned HQ pregate', author: 'fixture',
      state: 'OPEN', base: 'main', draft: false, files: [railPath] };
    const green: Receipt = { head, dir: ctx.universeRoot, rawDir: ctx.universeRoot, host: 'fixture',
      focused: ['pregate-runtime-finish.sim.test.ts'], focusedExit: 0 };
    const cases: { name: string; receipt: Receipt | null; older: string | null; action: string; cls?: string }[] = [
      { name: 'missing', receipt: null, older: null, action: 'wait', cls: 'no-receipt' },
      { name: 'stale', receipt: null, older: oldHead, action: 'refuse', cls: 'stale-head' },
      { name: 'conflict', receipt: { ...green, red: { failed: [{ name: 'merge-main', exit: 1 }] } }, older: null, action: 'refuse', cls: 'merge-conflict' },
      { name: 'red', receipt: { ...green, red: { failed: [{ name: 'changed-tsc', exit: 1 }] } }, older: null, action: 'refuse', cls: 'pregate-red' },
      { name: 'green', receipt: green, older: null, action: 'land' },
    ];
    for (const row of cases) {
      const reads: Array<[number, string]> = [];
      const deps: LandDeps = { stateRoot: join(ctx.universeRoot, row.name), now: () => new Date('2026-12-26T12:00:00Z'),
        mode: 'live', dry: true, slots: 1, listPrs: async () => [pr], prNow: async () => pr,
        receipt: (number, wanted) => { reads.push([number, wanted]); return number === 49343 && row.receipt?.head === wanted ? row.receipt : null; },
        olderReceiptHead: () => row.older, focused: () => ({ pass: 1, fail: 0 }), security: () => [],
        land: async () => { throw new Error('dry tick attempted to land'); }, post: () => {}, record: () => {},
      };
      const result = await tickLand(deps);
      const decision = result.decisions.find(d => d.pr === 49343 && d.head === head);
      if (result.error || decision?.action !== row.action || decision?.cls !== row.cls || !reads.some(([n, h]) => n === 49343 && h === head)) {
        return simWorldFailure(JSON.stringify({ case: row.name, decision, error: result.error, reads }), 'landing admission mismatch');
      }
      ctx.recorder.event('land.repair.49343', { case: row.name, action: decision.action, cls: decision.cls });
    }
    return { ok: true };
  },
}];
