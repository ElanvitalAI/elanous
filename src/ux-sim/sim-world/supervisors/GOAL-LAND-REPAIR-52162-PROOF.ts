import { join } from 'node:path';
import { tickLand, type LandDeps, type PrInfo, type Receipt } from '../../../land-graph/land-graph.js';
import { simWorldScenarios as opScene } from './GOAL-FAIL-STRUCT-ED73E9CB7F4D3799AC1C-14-PROOF.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-52162-PROOF',
  title: 'The OP tick proof survives current scheduling and landing requires a same-head green receipt',
  async run(ctx) {
    const proof = await opScene[0]!.run(ctx);
    if (!proof.ok) return proof;

    // Synthetic receipts exercise the landing path; they do not establish the live pregate result.
    const head = '070a6eafd3688fece7cb41c7d63ff0c64edbd48b';
    const oldHead = '751ee5ce49f6e149f2509d932d9a103c44451529';
    const file = 'src/ux-sim/goal-land-repair-52162-proof.test.ts';
    const pr: PrInfo = { number: 52162, head, base: 'main', state: 'OPEN', draft: false,
      title: 'Repair OP tick proof', author: 'fixture', files: [file] };
    const green: Receipt = { head, host: 'fixture', dir: ctx.universeRoot, rawDir: ctx.universeRoot, focused: [file] };
    const cases = [
      { name: 'missing', receipt: null, older: null, action: 'wait', cls: 'no-receipt' },
      { name: 'stale', receipt: null, older: oldHead, action: 'refuse', cls: 'stale-head' },
      { name: 'conflict', receipt: { ...green, red: { failed: [{ name: 'merge-main', exit: 1 }] } }, older: null, action: 'refuse', cls: 'merge-conflict' },
      { name: 'rules-red', receipt: { ...green, red: { failed: [{ name: 'rules-and-ratchets', exit: 1 }] } }, older: null, action: 'refuse', cls: 'pregate-red' },
      { name: 'baseline-red', receipt: { ...green, red: { failed: [{ name: 'baseline-ratchets', exit: 1 }] } }, older: null, action: 'refuse', cls: 'pregate-red' },
      { name: 'green', receipt: green, older: null, action: 'land', cls: null },
    ];
    for (const row of cases) {
      const reads: Array<[number, string]> = [];
      const deps: LandDeps = {
        now: () => new Date('2026-12-26T00:00:00Z'), stateRoot: join(ctx.universeRoot, row.name), mode: 'live', dry: true, slots: 1,
        listPrs: async () => [pr], prNow: async () => pr,
        receipt: (number, wanted) => { reads.push([number, wanted]); return number === 52162 && row.receipt?.head === wanted ? row.receipt : null; },
        olderReceiptHead: () => row.older, focused: () => ({ pass: 1, fail: 0 }), security: () => [],
        land: async () => { throw new Error('Dry simulation must not land a PR'); }, post: () => {}, record: () => {},
      };
      const tick = await tickLand(deps);
      const decision = tick.decisions.find(d => d.pr === 52162);
      const observed = { error: tick.error ?? null, action: decision?.action, cls: decision?.cls ?? null };
      ctx.recorder.event('land.repair.52162', { name: row.name, ...observed });
      if (observed.error !== null || observed.action !== row.action || observed.cls !== row.cls || !reads.some(([number, wanted]) => number === 52162 && wanted === head))
        return simWorldFailure(JSON.stringify({ name: row.name, observed, reads }), 'Unexpected landing decision');
    }
    return { ok: true };
  },
}];
