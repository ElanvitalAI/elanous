// 12-30: every third run of a day measured a cell again that no reader had looked at yet; the product moved once more before one came. Real: the store, the judge's round, git.
// Synthetic: the landing, the readers' answers, the runs.
import type { SimWorldScenario } from '../types.js';
import { withSceneProofs } from './GREEN-BY-SCENE-PROOF.js';

const run = withSceneProofs(async ({ example, yellow, want, rows, ran, at: { sceneMoved, productMoved } }) => {
  const unread = await yellow('nobody-read-it', /the scene proof is not read yet/u, { at: productMoved, onlyProof: true });
  want('it asks for a reader and not for a new run', !unread.why.some(w => /measure it again/u.test(w)), unread.why);
  await yellow('its-scene-moved-too', /the scene changed after the scene proof: measure it again/u, { at: sceneMoved, onlyProof: true });
  await yellow('read-and-moved', /the product changed after the scene proof: measure it again/u, { at: productMoved });
  await yellow('refused-by-its-readers', /critical gap/u, { at: productMoved, readers: [rows(), rows({ C1: 'critical' })], alsoCritical: 'C1' });
  // Proven, moved, read, and then one run on today's files: signed, and the reading is still the first one.
  const good = await example('one-run-at-the-end', { at: productMoved, later: [{ now: '2026-12-25T07:00:00.000Z', then: { main: productMoved } }] });
  want('one run at the end signs with the first reading', good.rounds.join() === 'yellow,green' && good.signed === 1 && good.stored.join() === 'proved,enough,proved', good);
  const red = await example('red-at-the-end', { at: productMoved, later: [{ now: '2026-12-25T07:00:00.000Z', then: { main: productMoved, outcome: 'main-red', onmain: [ran(false, 'C1 the approval keeps the evidence')] } }] });
  want('a red run at the end signs nothing', red.rounds.join() === 'yellow,yellow' && red.signed === 0, red);
  for (const [name, claim] of [['secret', 'The secret keeps the evidence'], ['deletion', 'The deletion keeps the evidence']] as const)
    await yellow(`${name}-read-and-moved`, /measure it again/u, { at: productMoved, claim, person: true });
});

export const simWorldScenarios: readonly SimWorldScenario[] = [{ id: 'READ-BEFORE-MEASURING-AGAIN', title: 'A proven scene is read before it is measured again, and only a run on today’s files signs', run }];
