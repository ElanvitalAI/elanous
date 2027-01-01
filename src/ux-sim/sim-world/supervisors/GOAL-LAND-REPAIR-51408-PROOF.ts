import { join } from 'node:path';
import { tickLand, type LandDeps, type PrInfo, type Receipt } from '../../../land-graph/land-graph.js';
import { simWorldScenarios as leaseScenes } from './lease-revoke-pending-stops-renew.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-51408-PROOF',
  title: 'Pending revocation repair and same-head landing admission',
  async run(ctx) {
    const lease = await leaseScenes[0]!.run(ctx);
    if (!lease.ok) return lease;

    // These are simulated receipts; only the parent can supply a live pregate receipt.
    const head = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
    const oldHead = '703d37c407b0e87d469c76fe689b2b95366c8c26';
    const file = 'src/secret/static-lease.ts';
    const pr: PrInfo = { number: 51408, head, base: 'main', state: 'OPEN', draft: false,
      title: 'Repair pending lease revocation', author: 'fixture', files: [file] };
    const green: Receipt = { head, host: 'fixture', dir: ctx.universeRoot, rawDir: ctx.universeRoot, focused: [file] };
    const cases = [
      { name: 'stale', receipt: null, older: oldHead, focused: { pass: 1, fail: 0 }, action: 'refuse', cls: 'stale-head' },
      { name: 'conflict', receipt: { ...green, red: { failed: [{ name: 'merge-main', exit: 1 }] } }, older: null, focused: { pass: 1, fail: 0 }, action: 'refuse', cls: 'merge-conflict' },
      { name: 'red', receipt: green, older: null, focused: { pass: 0, fail: 1 }, action: 'refuse', cls: 'baseline-failing-focused' },
      { name: 'green', receipt: green, older: null, focused: { pass: 1, fail: 0 }, action: 'land', cls: null },
    ];
    for (const row of cases) {
      const reads: Array<[number, string]> = [];
      const deps: LandDeps = {
        now: () => new Date('2026-12-27T00:00:00Z'), stateRoot: join(ctx.universeRoot, row.name), mode: 'live', dry: true, slots: 1,
        listPrs: async () => [pr], prNow: async () => pr,
        receipt: (number, wanted) => { reads.push([number, wanted]); return number === 51408 && row.receipt?.head === wanted ? row.receipt : null; },
        olderReceiptHead: () => row.older, focused: () => row.focused, security: () => [],
        terra: () => ({ verdict: 'pass', securityFindings: [] }),
        land: async () => { throw new Error('Dry simulation must not land a PR'); }, post: () => {}, record: () => {},
      };
      const tick = await tickLand(deps);
      const decision = tick.decisions.find(d => d.pr === 51408);
      const observed = { error: tick.error ?? null, action: decision?.action, cls: decision?.cls ?? null };
      ctx.recorder.event('land.repair.51408', { name: row.name, ...observed });
      if (observed.error !== null || observed.action !== row.action || observed.cls !== row.cls || !reads.some(([number, wanted]) => number === 51408 && wanted === head))
        return simWorldFailure(JSON.stringify({ name: row.name, observed, reads }), 'Unexpected landing decision');
    }
    return { ok: true };
  },
}];
