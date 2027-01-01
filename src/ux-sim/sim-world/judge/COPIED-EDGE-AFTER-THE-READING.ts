// COPIED-EDGE-AFTER-THE-READING (DIRECTOR 12-30, after CEO 12-25: a hole at the edge becomes a follow-up, only what is critical refuses).
// A guarded cell whose edge sentence stands in other cells too was never signed, not even after DIRECTOR had signed the reading of its own scene.
import type { GoalContract } from '../../../kit/goal-contract/index.js';
import type { SimWorldScenario } from '../types.js';
import { withSceneProofs } from './GREEN-BY-SCENE-PROOF.js';

const ID = 'COPIED-EDGE-AFTER-THE-READING', EDGE = 'A missing item stops the approval', CLAIM = 'The approval of a payment keeps the evidence';
const run = withSceneProofs(async ({ example, green, yellow, want }) => {
  const sameEdge = [{ edge: EDGE }, { edge: EDGE }];
  const proof = { kind: 'sim', ref: 'supervisors/SETTLED-FORMULA-ONE', status: 'exists' } as const;
  const guarded = { claim: CLAIM, instead: { core: [{ id: 'C1', claim: CLAIM, security4: 'data-loss' as const, proof }], edges: [{ id: 'E1', case: EDGE, expect: 'pinned', proof }] } satisfies Partial<GoalContract> };
  const ordinary = await green('ordinary', { neighbours: sameEdge });
  want('an ordinary cell goes on as before', ordinary.added.length === 0, ordinary.added);

  const read = await green('guarded-read', { ...guarded, person: true, neighbours: sameEdge });
  want('one follow-up for the sentence names every cell that carries it', read.added.length === 1 && read.added[0]!.startsWith('FU-COPIED-EDGE-') && ['CELL-GUARDED-READ', 'NEIGHBOUR-0', 'NEIGHBOUR-1'].every(id => read.gaps[0]!.includes(id)), read);
  want('the signature names the follow-up', !!read.evidence?.includes(read.added[0]!), read.evidence);
  const both = await green('guarded-both', { ...guarded, person: true, neighbours: sameEdge.map(n => ({ ...n, event: 'An approval arrives at the shipped entry' })) });
  want('a shared edge and a shared event are two sentences', both.added.length === 2, both.added);
  const same = await example('guarded-again', { ...guarded, person: true, neighbours: sameEdge });
  want('the same sentence gives the same follow-up', same.added.join() === read.added.join(), same.added);

  await yellow('guarded-not-read', /waits for DIRECTOR's reading/u, { ...guarded, neighbours: sameEdge });
  await yellow('guarded-own-edge-not-read', /waits for DIRECTOR's reading/u, guarded);
  await yellow('guarded-copied-promise', /not this cell's own/u, { ...guarded, person: true, neighbours: [{ claim: CLAIM }, { claim: CLAIM }] });
});

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: ID, title: 'A shared edge does not stop a guarded cell whose reading is signed', run },
];
