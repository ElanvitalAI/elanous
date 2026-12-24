import { expect, test } from 'bun:test';
import { settledFromContract, type GoalContract } from '../goal-contract/index.js';
import { bindPlannedScenes, contractSceneRegistrationKey, contractUnregisteredScenes } from './contract-evidence.js';

const contract = (ref: string, status: 'new' | 'exists' = 'new'): GoalContract => ({ contract: 'goal-contract@1', sim: { device: 'supervisors', status: 'exists' },
  core: [{ id: 'C1', claim: 'c', security4: 'none', proof: { kind: 'sim', ref, status } }], edges: [{ id: 'E1', case: 'e', expect: 'pinned', proof: { kind: 'sim', ref, status } }],
  universe: [{ id: 'U1', universe: 'test', event: 'e', proof: { kind: 'synthetic', ref: `eln sim run ${ref} --cell A`, status: 'exists' } }] });
const worlds = (rows: Record<string, string[]>) => [(w: string) => rows[w] && new Set(rows[w]), Object.keys(rows)] as const;
const refs = (c: GoalContract) => [c.core[0]!.proof.ref, c.universe![0]!.proof.ref, c.sim!.device];

test('the one scene named after the cell is the planned one, whatever its world or wrapping; the device stays as written', () => {
  expect(refs(bindPlannedScenes(contract('supervisors/A'), 'A', ...worlds({ supervisors: ['GOAL-A-PROOF', 'B'] })))).toEqual(['supervisors/GOAL-A-PROOF', 'eln sim run supervisors/GOAL-A-PROOF --cell A', 'supervisors']);
  expect(refs(bindPlannedScenes(contract('supervisors/GOAL-A-PROOF'), 'A', ...worlds({ supervisors: ['B'], fleet: ['A'] })))).toEqual(['fleet/A', 'eln sim run fleet/A --cell A', 'supervisors']);
});

test('a registered, ambiguous, absent, longer, existing or foreign name stays as written', () => {
  for (const [c, cell, rows] of [
    [contract('supervisors/A'), 'A', { supervisors: ['A', 'GOAL-A-PROOF'] }],
    [contract('supervisors/A'), 'A', { supervisors: [], fleet: ['A'], ops: ['A'] }],
    [contract('supervisors/A'), 'A', { supervisors: ['A-2', 'GOAL-A-2-PROOF'] }],
    [contract('supervisors/A', 'exists'), 'A', { supervisors: ['GOAL-A-PROOF'] }],
    [contract('supervisors/A'), 'B', { supervisors: ['GOAL-A-PROOF', 'GOAL-B-PROOF'] }],
  ] as const) expect(bindPlannedScenes(c, cell, ...worlds(rows as unknown as Record<string, string[]>))).toBe(c);
});

test('the shipped scene fills the device slot only while the planned world is on main', () => {
  const c = bindPlannedScenes(contract('supervisors/A'), 'A', ...worlds({ fleet: ['A'] }));
  const evidence = { passedProofs: new Set(['sim:fleet/A', 'synthetic:eln sim run fleet/A --cell A']), passedSceneRows: new Set(['C1', 'E1', 'U1']), reviewCoreClear: true, securityClear: true };
  expect(settledFromContract(c, { ...evidence, deviceRegistered: true }).missing).toEqual([]);
  expect(settledFromContract(c, { ...evidence, deviceRegistered: false }).missing).toEqual(['sim']);
  expect(settledFromContract(contract('fleet/A'), { ...evidence, deviceRegistered: true }).missing).toEqual(['sim']);
});

test('the refusal key names what a planned name is read as', () => {
  const real = 'SPOT-USERNS-JOB-MIRROR-ACCESS-FAIL', c = contract(`supervisors/GOAL-${real}-PROOF`);
  expect(contractSceneRegistrationKey(c, undefined, real)).toBe(`supervisors/GOAL-${real}-PROOF=ops/${real}`);
  expect(contractSceneRegistrationKey(c)).toBe(`supervisors/GOAL-${real}-PROOF`);
  expect(contractUnregisteredScenes(c, undefined, real)).toEqual([]);
});
