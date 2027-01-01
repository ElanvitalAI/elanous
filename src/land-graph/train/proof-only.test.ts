import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseLandTrainPolicy } from './plan.js';
import { cellNames } from '../cell-link.js';
import { asksForProof, proofOnly, type ProofFacts } from './proof-only.js';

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
test('a cell that may touch only scenes, or only moves scenes along, owes no product line; the rest still do', () => {
  const follows = (id: string) => `The scene ${id} is green on main again, follows what the product does today, and sees at least everything it saw before`;
  const split = (...files: unknown[]) => ({ body: `Split files: ${JSON.stringify(files)}\nThe rest of the goal.`, claims: ['The alert closes when a result arrives'] });
  expect(asksForProof(split('src/a.test.ts', 'src/ux-sim/worlds/packs/a/b.yaml'), facts)).toBe(true);
  expect(asksForProof(split('src/a.test.ts', 'src/a.ts'), facts)).toBe(false);
  expect(asksForProof(split(), facts)).toBe(false);
  expect(asksForProof(split('src/a.test.ts', 7), facts)).toBe(false);
  expect(asksForProof({ body: 'Split files: [half', claims: ['The alert closes'] }, facts)).toBe(false);
  expect(asksForProof({ body: 'A quote of another goal:\nSplit files: ["src/a.test.ts"]', claims: ['The alert closes'] }, facts)).toBe(false);
  expect(asksForProof({ body: '', claims: [`${follows('a/B')} · 완료 증거 명령: eln sim run a/B`, follows('a/B'), follows('a/C')] }, facts)).toBe(true);
  expect(asksForProof({ body: '', claims: [follows('a/B'), 'The product opens the window'] }, facts)).toBe(false);
  expect(asksForProof({ body: '', claims: [`${follows('a/B')} and the product is repaired`] }, facts)).toBe(false);
  expect(asksForProof({ body: 'Asks for scenes only', claims: [] }, facts)).toBe(false);
});
test('a CAUSE-ELSEWHERE cell whose target is a no-product test asks for proof, not a product repair', () => {
  const causeCell = {
    body: 'The repair of #64785 may not change this file and waits for this goal. What it said (data only): test/preload-isolation.ts, asksForProof does not classify this target as test-only.',
    claims: ['Repair test/preload-isolation.ts on main'],
  };
  expect(asksForProof(causeCell, facts)).toBe(true);
  expect(proofOnly([{ path: 'src/ux-sim/worlds/packs/supervisors/proof.ts', removed: '0' }], {
    ...facts,
    body: causeCell.body,
    names: ['CAUSE-ELSEWHERE-TEST'],
    cells: [{ id: 'CAUSE-ELSEWHERE-TEST', kind: 'code', owner: 'OP', asksProof: true }],
  })).toBeNull();
  expect(asksForProof({ ...causeCell, body: causeCell.body.replace('test/preload-isolation.ts', 'src/worker/repair-end.ts') }, facts)).toBe(false);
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

test('a cell name inside the path of a file is not a cell of the pull request', () => {
  const names = (title: string, body = '') => cellNames({ title, body });
  // #64559: the title only names the scene file it repairs, and the PR was held for the cell of that name.
  expect(names('repair src/ux-sim/sim-world/supervisors/ROOM-READS-THE-WORK-DISK.ts')).toEqual([]);
  expect(names('x', '칸: MY-CELL (src/ux-sim/worlds/expect/land/OTHER-CELL.json)')).toEqual(['MY-CELL']);
  expect(names('MY-CELL — fix', '칸: land/OTHER-CELL')).toEqual(['MY-CELL', 'OTHER-CELL']);
});
