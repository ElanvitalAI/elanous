import { join } from 'node:path';
import { tickLand, type LandDeps, type PrInfo, type Receipt } from '../../../land-graph/land-graph.js';
import { simWorldScenarios as wideChecks } from './cut-tests-run-after-landing.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

// The PR service and receipts are fixtures; this does not claim the real PR was updated or landed.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-57044-PROOF',
  title: 'Merged wide checks and same-head landing decisions remain distinct',
  async run(ctx) {
    const wide = await wideChecks[0]!.run(ctx);
    if (!wide.ok) return wide;
    const head = 'a'.repeat(40);
    const otherHead = 'b'.repeat(40);
    const pr: PrInfo = { number: 57044, head, title: 'Landing repair', author: 'fixture', state: 'OPEN', base: 'main', draft: false, files: ['src/kit/gate-desk/cheap-check.ts'] };
    const green: Receipt = { head, dir: ctx.universeRoot, rawDir: ctx.universeRoot, host: 'fixture', focused: ['src/kit/gate-desk/cheap-check.test.ts'] };
    for (const step of ['green', 'merge-main', 'other-head'] as const) {
      const reads: Array<[number, string]> = [];
      const receipt: Receipt = step === 'merge-main' ? { ...green, red: { failed: [{ name: 'merge-main', exit: 1 }] } } : green;
      const deps: LandDeps = {
        now: () => new Date('2026-12-26T00:00:00Z'), stateRoot: join(ctx.universeRoot, `tick-${step}`), mode: 'live', dry: true, slots: 1,
        listPrs: async () => [pr], prNow: async () => pr,
        receipt: (number, wanted) => { reads.push([number, wanted]); return number === pr.number && wanted === (step === 'other-head' ? otherHead : head) ? receipt : null; },
        olderReceiptHead: () => step === 'other-head' ? otherHead : null,
        focused: () => ({ pass: 1, fail: 0 }), security: () => [],
        land: async () => { throw new Error('dry tick must not land'); }, post: () => {}, record: () => {},
      };
      const result = await tickLand(deps);
      const decision = result.decisions.find(d => d.pr === 57044);
      const expected = step === 'green' ? 'land' : 'refuse';
      const expectedClass = step === 'merge-main' ? 'merge-conflict' : step === 'other-head' ? 'stale-head' : undefined;
      if (!reads.some(([number, wanted]) => number === 57044 && wanted === head) || result.error || decision?.action !== expected || decision?.cls !== expectedClass) {
        return simWorldFailure(`unexpected ${step} tick decision`, JSON.stringify({ reads, decision, error: result.error, expected, expectedClass }));
      }
    }
    return { ok: true };
  },
}];
