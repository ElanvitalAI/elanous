import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseLandTrainPolicy } from './plan.js';
import { proofOnly, type ProofFacts } from './proof-only.js';

const facts: ProofFacts = { kinds: [['docs', /^docs\/|\.md$/], ['tests', /\.test\.ts$|^src\/ux-sim\/|^scripts\/ratchets\//]], extra: /^tests?\//, body: '',
  names: ['CODE-1'], cells: [{ id: 'CODE-1', kind: 'code', owner: 'TC' }], exemptKinds: ['measure'], exemptIds: /^MAIN-RED-/ };
const scene = [{ path: 'src/ux-sim/worlds/packs/land/a.yaml', removed: '0' }];
test('a scene alone does not finish a code cell; one product line does', () => {
  expect(proofOnly(scene, facts)).toMatchObject({ cell: 'CODE-1', owner: 'TC' });
  expect(proofOnly([...scene, { path: 'src/runtime.ts', removed: '0' }], facts)).toBeNull();
});
test('its own word, a main repair and another kind of cell pass; so does whatever is not known', () => {
  expect(proofOnly(scene, { ...facts, body: 'Changes: tests only — exercises the scene' })).toBeNull();
  expect(proofOnly(scene, { ...facts, names: ['CODE-1', 'MAIN-RED-X'] })).toBeNull();
  expect(proofOnly(scene, { ...facts, cells: [{ id: 'OPS-1', kind: 'ops', owner: null }] })).toBeNull();
  expect(proofOnly(scene, { ...facts, names: ['SC-1234'], cells: [] })).toBeNull();
  expect(proofOnly([], facts)).toBeNull();
});
test('the shipped rule stops a scene cell that changed no product and did not say so (12-25: three repairs had named their own cells here)', () => {
  const policy = parseLandTrainPolicy(readFileSync(join(resolve(import.meta.dir, '../../..'), 'graphs/policies/land-train.yaml'), 'utf8'));
  for (const cell of ['SCENE-LOOKS-REPAIR-PROPOSAL-LANDS', 'PROMISE-KEPT-MACHINE-LIFECYCLE-SCALE-OUT', 'SIM-RED-LAND-TRAIN-V2']) {
    const own: ProofFacts = { ...policy.proofOnly!, kinds: policy.systemLands!.kinds, body: `칸: ${cell}`, names: [cell], cells: [{ id: cell, kind: 'code', owner: 'OP' }] };
    const scene = [{ path: 'src/ux-sim/sim-world/supervisors/A.ts', removed: '2' }];
    expect(proofOnly(scene, own)?.cell).toBe(cell);
    expect(proofOnly(scene, { ...own, body: `${own.body}\nChanges: tests only — the cell asks for a scene` })).toBeNull();
  }
});
