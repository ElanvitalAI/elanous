// 12-31: the comment spoke of a «type-check» and the comparison was off for every scene. 12-30: a comment and one optional field in the file that every scene imports made 112 good proofs old in an hour; no running code had changed.
// Real: the store, the judge's round, git, the compiler. Synthetic: the landing, the readers' answers, the runs.
import type { SimWorldScenario } from '../types.js';
import { withSceneProofs } from './GREEN-BY-SCENE-PROOF.js';

const run = withSceneProofs(async ({ example, green, yellow, want, at: { helper, helperTypes, helperBroken, sceneMoved } }) => {
  const kept = await green('a-comment-and-a-field', { at: helperTypes });
  want('the receipt says why the proof still holds', /same running code of the scene, only types\/comments changed since [0-9a-f]{12}/u.test(JSON.stringify(kept)), kept);
  const old = /the scene changed after the scene proof: measure it again/u;
  await yellow('one-changed-constant', old, { at: helper });
  await yellow('it-does-not-compile', old, { at: helperBroken });
  await yellow('the-scene-itself', old, { at: sceneMoved });
  // Proven again after the types moved: the reading of the same running code still counts.
  const again = await example('proven-again', { later: [{ now: '2026-12-25T07:00:00.000Z', then: { main: helperTypes } }] });
  want('a new run does not ask for new readers', again.rounds.join() === 'green,green', again);
  for (const [name, claim] of [['secret', 'The secret keeps the evidence'], ['deletion', 'The deletion keeps the evidence']] as const)
    await yellow(`${name}-waits-for-its-person`, /./u, { at: helperTypes, claim });
});

export const simWorldScenarios: readonly SimWorldScenario[] = [{ id: 'TYPES-ALONE-MAKE-NO-PROOF-OLD', title: 'A scene file whose running code is the same makes no proof old', run }];
