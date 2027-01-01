// 칸: LANDED-CONTRACT-TEST-PROOF · SCENE-AUTHOR-F59B161A854DE00A2D91E6D2
// Exercise the landed contract test's real settlement entry points with independent expectations.
import { isDeepStrictEqual } from 'node:util';
import { settledFromContract, settlementGaps, type GoalContract } from '../../../kit/goal-contract/index.js';
import type { SimWorldScenario } from '../types.js';

const contract: GoalContract = {
  contract: 'goal-contract@1',
  core: Array.from({ length: 74 }, (_, i) => ({ id: `C${i + 1}`, claim: `Synthetic claim ${i + 1}`,
    security4: 'none' as const, proof: { kind: 'test' as const, ref: `test/synthetic-${i + 1}.test.ts`, status: 'exists' as const } })),
  sim: { device: 'supervisors', status: 'exists' },
  edges: [{ id: 'E1', case: 'Missing evidence', expect: 'pinned', proof: { kind: 'sim', ref: 'supervisors/SYNTHETIC', status: 'exists' } }],
  universe: [{ id: 'U1', universe: 'test', event: 'Inject evidence', proof: { kind: 'sim', ref: 'supervisors/SYNTHETIC', status: 'exists' } }],
};

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LANDED-CONTRACT-TEST-PROOF', title: 'Every one of 74 core proofs is required for settlement',
  async run(ctx) {
    const passedProofs = new Set(['sim:supervisors/SYNTHETIC', ...Array.from({ length: 74 }, (_, i) => `test:test/synthetic-${i + 1}.test.ts`)]);
    const evidence = { passedProofs, passedSceneRows: new Set(['E1', 'U1']), reviewCoreClear: true, securityClear: true };
    for (let n = 1; n <= 74; n++) {
      const key = `test:test/synthetic-${n}.test.ts`;
      passedProofs.delete(key);
      const actual = { settlement: settledFromContract(contract, evidence), gaps: settlementGaps(contract, evidence, 'core') };
      const expected = { settlement: { settled: false, missing: ['core'], next: 'Complete core' }, gaps: [`C${n} test test/synthetic-${n}.test.ts`] };
      ctx.recorder.event('contract.proof.missing', { row: `C${n}`, actual });
      if (!isDeepStrictEqual(actual, expected)) return { ok: false, reason: 'missing core proof', diff: `C${n}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(actual)}` };
      passedProofs.add(key);
    }
    const actual = settledFromContract(contract, evidence);
    const expected = { settled: true, missing: [], next: null };
    ctx.recorder.event('contract.proof.complete', { actual });
    return isDeepStrictEqual(actual, expected) ? { ok: true } : { ok: false, reason: 'complete core proof', diff: `expected ${JSON.stringify(expected)}, observed ${JSON.stringify(actual)}` };
  },
}];
