import { expect, test } from 'bun:test';
import { contractRowDevice } from './door-address.js';
import type { GoalContract } from './index.js';

const proof = { kind: 'sim' as const, ref: 'supervisors/EXAMPLE', status: 'new' as const };
const contract: GoalContract = { contract: 'goal-contract@1', sim: { device: 'graph', status: 'exists' },
  core: [{ id: 'C1', claim: 'one', security4: 'none', proof }], edges: [{ id: 'E1', case: 'two', expect: 'fixed', proof }],
  universe: [{ id: 'U1', universe: 'test', event: 'three', proof }] };

test('row folder repairs the device without changing the original', () => {
  const changed = contractRowDevice(contract);
  expect(changed.sim?.device).toBe('supervisors');
  expect(contract.sim?.device).toBe('graph');
  expect(changed.core).toEqual(contract.core);
});

test('conflicting row folders are refused', () => {
  expect(() => contractRowDevice({ ...contract, edges: [{ ...contract.edges[0]!, proof: { ...proof, ref: 'graph/EXAMPLE' } }] })).toThrow('The proof rows name different scene folders.');
});

test('scene names change only for a unique registered scene belonging to the cell', async () => {
  const { contractSceneNames } = await import('./door-address.js');
  const c = { ...contract, core: contract.core.map(r => ({ ...r, proof: { ...proof, ref: 'supervisors/EXAMPLE' } })) };
  const registry = (rows: Record<string, string[]>) => (w: string) => rows[w] ? new Set(rows[w]) : undefined;
  const say: string[] = [];
  const fixed = contractSceneNames(c, 'EXAMPLE', registry({ supervisors: ['GOAL-EXAMPLE-PROOF'] }), ['supervisors'], m => say.push(m));
  expect(fixed.core[0]?.proof).toMatchObject({ ref: 'supervisors/GOAL-EXAMPLE-PROOF', planned: 'supervisors/EXAMPLE' });
  for (const scenes of [[], ['GOAL-EXAMPLE-PROOF', 'EXAMPLE-PROOF']]) {
    expect(contractSceneNames(c, 'EXAMPLE', registry({ supervisors: scenes }), ['supervisors'], m => say.push(m))).toBe(c);
  }
  expect(say).toHaveLength(2);
});

test('a cell whose literal id begins GOAL is not mistaken for a different cell', async () => {
  const { contractSceneNames } = await import('./door-address.js');
  const c = { ...contract, core: contract.core.map(r => ({ ...r, proof: { ...proof, ref: 'supervisors/GOAL-EXAMPLE' } })) };
  const messages: string[] = [];
  const registry = (w: string) => w === 'supervisors' ? new Set(['EXAMPLE']) : undefined;
  expect(contractSceneNames(c, 'GOAL-EXAMPLE', registry, ['supervisors'], m => messages.push(m))).toBe(c);
  expect(messages).toEqual(['GOAL-EXAMPLE: no registered scene names this cell; the scene name was not changed.']);
});

test('a safe synthetic scene command follows the repaired scene name', async () => {
  const { contractSceneNames } = await import('./door-address.js');
  const c: GoalContract = { ...contract, universe: [{ ...contract.universe![0]!, proof: { kind: 'synthetic', ref: 'eln sim run supervisors/EXAMPLE --cell EXAMPLE', status: 'exists' } }] };
  const fixed = contractSceneNames(c, 'EXAMPLE', w => w === 'supervisors' ? new Set(['GOAL-EXAMPLE-PROOF']) : undefined, ['supervisors']);
  expect(fixed.universe![0]!.proof).toMatchObject({ ref: 'eln sim run supervisors/GOAL-EXAMPLE-PROOF --cell EXAMPLE', planned: 'supervisors/EXAMPLE' });
});
