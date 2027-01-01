import { join } from 'node:path';
import { tickLand, type LandDeps, type PrInfo, type Receipt } from '../../../land-graph/land-graph.js';
import { simWorldScenarios as parityScene } from './GOAL-SPOT-GATE-ENV-PARITY-PROOF.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-52125-PROOF',
  title: 'Spot parity survives the merge and landing requires a same-head green receipt',
  async run(ctx) {
    const parity = await parityScene[0]!.run(ctx);
    if (!parity.ok) return parity;

    // Fixture receipts exercise admission only; the parent supplies the live receipt.
    const head = '68a94748dafb3e8097f51b3c44d687c53ad9c04c';
    const oldHead = '4649de2af6a28e0ef4610e2af9eacfde6e40bd33';
    const file = 'src/ux-sim/goal-land-repair-52125.test.ts';
    const pr: PrInfo = { number: 52125, head, base: 'main', state: 'OPEN', draft: false,
      title: 'Spot gate parity', author: 'fixture', files: [file] };
    const green: Receipt = { head, host: 'fixture', dir: ctx.universeRoot, rawDir: ctx.universeRoot, focused: [file] };
    const cases = [
      { name: 'missing', receipt: null, older: null, action: 'wait', cls: 'no-receipt' },
      { name: 'stale', receipt: null, older: oldHead, action: 'refuse', cls: 'stale-head' },
      { name: 'conflict', receipt: { ...green, red: { failed: [{ name: 'merge-main', exit: 1 }] } }, older: null, action: 'refuse', cls: 'merge-conflict' },
      { name: 'changed-tsc-red', receipt: { ...green, red: { failed: [{ name: 'changed-tsc', exit: 1 }] } }, older: null, action: 'refuse', cls: 'pregate-red' },
      { name: 'green', receipt: green, older: null, action: 'land', cls: null },
    ];
    for (const row of cases) {
      const reads: Array<[number, string]> = [];
      const deps: LandDeps = {
        now: () => new Date('2026-12-27T00:00:00Z'), stateRoot: join(ctx.universeRoot, row.name), mode: 'live', dry: true, slots: 1,
        listPrs: async () => [pr], prNow: async () => pr,
        receipt: (number, wanted) => { reads.push([number, wanted]); return number === 52125 && row.receipt?.head === wanted ? row.receipt : null; },
        olderReceiptHead: () => row.older, focused: () => ({ pass: 1, fail: 0 }), security: () => [],
        land: async () => { throw new Error('Dry simulation must not land a PR'); }, post: () => {}, record: () => {},
      };
      const tick = await tickLand(deps);
      const decision = tick.decisions.find(d => d.pr === 52125);
      const observed = { error: tick.error ?? null, action: decision?.action, cls: decision?.cls ?? null };
      ctx.recorder.event('land.repair.52125', { name: row.name, ...observed });
      if (observed.error !== null || observed.action !== row.action || observed.cls !== row.cls || !reads.some(([number, wanted]) => number === 52125 && wanted === head))
        return simWorldFailure(JSON.stringify({ name: row.name, observed, reads }), 'Unexpected landing decision');
    }
    return { ok: true };
  },
}];
