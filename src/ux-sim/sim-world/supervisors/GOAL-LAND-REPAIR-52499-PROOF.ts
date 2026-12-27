import { join } from 'node:path';
import { tickLand, type LandDeps, type PrInfo, type Receipt } from '../../../land-graph/land-graph.js';
import { simWorldScenarios as organ } from '../ops/organ-rename-stage-lead.js';
import { simWorldScenarios as review } from './REVIEW-LOOP-ELAN-BODY-DOORS.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-52499-PROOF',
  title: 'Merged scenes retain their behavior and landing requires a green same-head receipt',
  async run(ctx) {
    for (const scene of [organ[0]!, review[0]!]) {
      const result = await scene.run(ctx);
      if (!result.ok) return result;
    }
    const head = '7a9d90fb937d2266a3eb1ee96d51624ddc24ef46';
    const pr: PrInfo = { number: 52499, head, base: 'main', state: 'OPEN', draft: false,
      title: 'Scenes walk the new rows', author: 'fixture', files: ['src/ux-sim/sim-world/ops/organ-rename-stage-lead.ts'] };
    const green: Receipt = { head, host: 'fixture', dir: ctx.universeRoot, rawDir: ctx.universeRoot, focused: pr.files };
    for (const row of [
      { name: 'missing', receipt: null, action: 'wait', cls: 'no-receipt' },
      { name: 'conflict', receipt: { ...green, red: { failed: [{ name: 'merge-main', exit: 1 }] } }, action: 'refuse', cls: 'merge-conflict' },
      { name: 'green', receipt: green, action: 'land', cls: null },
    ]) {
      const reads: string[] = [];
      const deps: LandDeps = {
        now: () => new Date('2026-12-26T00:00:00Z'), stateRoot: join(ctx.universeRoot, row.name), mode: 'live', dry: true, slots: 1,
        listPrs: async () => [pr], prNow: async () => pr,
        receipt: (_number, wanted) => { reads.push(wanted); return row.receipt?.head === wanted ? row.receipt : null; },
        olderReceiptHead: () => null, focused: () => ({ pass: 1, fail: 0 }), security: () => [],
        land: async () => { throw new Error('Dry simulation must not land'); }, post: () => {}, record: () => {},
      };
      const result = await tickLand(deps), decision = result.decisions.find(d => d.pr === 52499);
      if (result.error || decision?.action !== row.action || (decision?.cls ?? null) !== row.cls || !reads.includes(head))
        return simWorldFailure(JSON.stringify({ name: row.name, error: result.error, decision, reads }), 'Unexpected landing decision');
    }
    return { ok: true };
  },
}];
