import { expect, test } from 'bun:test';
import { settledFromContract, settlementGaps, type GoalContract } from '../src/kit/goal-contract/index.js';

const contract: GoalContract = {
  contract: 'goal-contract@1',
  core: Array.from({ length: 74 }, (_, index) => ({
    id: `C${index + 1}`,
    claim: `Synthetic claim ${index + 1}`,
    security4: 'none' as const,
    proof: { kind: 'test' as const, ref: `test/synthetic-${index + 1}.test.ts`, status: 'exists' as const },
  })),
  sim: { device: 'supervisors', status: 'exists' },
  edges: [{ id: 'E1', case: 'Missing evidence', expect: 'pinned', proof: { kind: 'sim', ref: 'supervisors/SYNTHETIC', status: 'exists' } }],
  universe: [{ id: 'U1', universe: 'test', event: 'Inject evidence', proof: { kind: 'sim', ref: 'supervisors/SYNTHETIC', status: 'exists' } }],
};

test('rejects a 74-row contract when one row has no passing proof', () => {
  const passedProofs = new Set([
    ...Array.from({ length: 73 }, (_, index) => `test:test/synthetic-${index + 1}.test.ts`),
    'sim:supervisors/SYNTHETIC',
  ]);
  const evidence = {
    passedProofs,
    passedSceneRows: new Set(['E1', 'U1']),
    reviewCoreClear: true,
    securityClear: true,
  };
  expect(settledFromContract(contract, evidence)).toEqual({ settled: false, missing: ['core'], next: 'Complete core' });
  expect(settlementGaps(contract, evidence, 'core')).toEqual(['C74 test test/synthetic-74.test.ts']);
  passedProofs.add('test:test/synthetic-74.test.ts');
  expect(settledFromContract(contract, evidence)).toEqual({ settled: true, missing: [], next: null });
});
