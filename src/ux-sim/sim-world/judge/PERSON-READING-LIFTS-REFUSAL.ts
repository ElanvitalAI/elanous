// A guarded cell was refused before DIRECTOR read its proof. His reading changed nothing the judge remembered, so the old refusal stood up to three hours longer.
import type { SimWorldScenario } from '../types.js';
import { withSceneProofs } from './GREEN-BY-SCENE-PROOF.js';

const guarded = { claim: 'The approval of a customer keeps the evidence', rowsUnseen: true } as const;
const run = withSceneProofs(async ({ example, want }) => {
  const read = await example('read-later', { ...guarded, personAt: '2026-12-25T06:20:00.000Z', later: [{ now: '2026-12-25T06:10:00.000Z' }, { now: '2026-12-25T06:20:00.000Z' }] });
  want('it waits for the person, and is signed in the first round after the reading', read.rounds.join() === 'yellow,yellow,green' && read.signed === 1, read);
  const never = await example('never-read', { ...guarded, later: [{ now: '2026-12-25T06:10:00.000Z' }, { now: '2026-12-25T06:20:00.000Z' }] });
  want('without the reading nothing is signed', never.rounds.join() === 'yellow,yellow,yellow' && never.signed === 0, never);
  // Its owner cannot read for DIRECTOR: since #64935 no request goes to the owner, and the refusal itself says for whom the cell waits.
  want('the refusal says for whom it waits, and no mail goes to its owner', never.why.some(w => /waits for DIRECTOR's reading/u.test(w)) && !never.posts.some(p => p.includes('CELL-NEVER-READ')), [never.why, never.posts]);
});

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: 'PERSON-READING-LIFTS-REFUSAL', title: 'The first round after DIRECTOR read a proof signs it; an older refusal does not stand in front', run },
];
