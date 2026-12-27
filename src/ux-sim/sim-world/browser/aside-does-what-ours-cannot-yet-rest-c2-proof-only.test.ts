import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { parseLandTrainPolicy } from '../../../land-graph/train/plan.js';
import { proofOnly } from '../../../land-graph/train/proof-only.js';

const CELL = 'ASIDE-DOES-WHAT-OURS-CANNOT-YET';
const REFUSAL = `proof only: ${CELL} asks for a repair and this changes no product line. Add it, or write «Changes: tests only — <why>» in the body.`;
const policy = parseLandTrainPolicy(readFileSync(new URL('../../../../graphs/policies/land-train.yaml', import.meta.url), 'utf8'));
const files = [
  { path: 'src/ux-sim/sim-world/browser/aside-does-what-ours-cannot-yet-rest-c2.sim.test.ts', removed: '0' },
  { path: 'src/ux-sim/sim-world/browser/aside-does-what-ours-cannot-yet-rest-c2.ts', removed: '0' },
  { path: 'src/ux-sim/worlds/expect/browser/aside-does-what-ours-cannot-yet-rest-c2.json', removed: '0' },
  { path: 'src/ux-sim/worlds/packs/browser/aside-does-what-ours-cannot-yet-rest-c2.yaml', removed: '0' },
] as const;
const facts = {
  ...policy.proofOnly!,
  kinds: policy.systemLands!.kinds,
  names: [CELL],
  cells: [{ id: CELL, kind: 'code', owner: 'UX' }],
};

test('C2 scene repair clears its proof-only refusal with an explicit tests-only body', () => {
  const refused = proofOnly(files, { ...facts, body: `Cell: ${CELL}` });
  expect(refused?.reason).toBe(REFUSAL);

  const accepted = proofOnly(files, {
    ...facts,
    body: `Cell: ${CELL}\nChanges: tests only — the C2 scene verifies the already-implemented Aside approval path; it changes no product line.`,
  });
  expect(accepted).toBeNull();
});
