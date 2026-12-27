import type { SimWorldScenario } from '../types.js';
import { withSceneProofs } from './GREEN-BY-SCENE-PROOF.js';

export const ID = 'JUDGE-SAYS-IT-WAITS-FOR-A-PERSON';
// The names of the cases become cell ids, so none of them may hold one of the words.
const RULES = 'no shadow mode · no customer names in git · 고객 이름 0 · 삭제 0';

const run = withSceneProofs(async ({ example, green, yellow, want }) => {
  await green('in-a-rule', { stop: RULES });
  await green('in-a-rule-heard', { heard: true, stop: RULES });
  const claim = 'The approval of a customer keeps the evidence';
  await yellow('in-a-promise', /waits for DIRECTOR's reading/u, { claim, stop: RULES });
  await yellow('in-the-criterion', /waits for DIRECTOR's reading/u, { done: 'The deletion of a folder is asked first' });
  await yellow('in-the-title', /waits for DIRECTOR's reading/u, { title: 'The payment page keeps its amount' });
  await yellow('one-cell-says-who-it-waits-for', /waits for DIRECTOR's reading/u, { heard: true, claim });
  const held = await example('held', { heard: true, held: true });
  want('a cell under a hold is not said to wait for a reading', held.status === 'yellow' && !held.why.some(w => /DIRECTOR's reading/u.test(w)), held);
  await green('read-by-a-person', { heard: true, claim, person: true });
});

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: ID, title: 'Only what a cell promises makes it wait for a person, and the judge says so', run },
];
