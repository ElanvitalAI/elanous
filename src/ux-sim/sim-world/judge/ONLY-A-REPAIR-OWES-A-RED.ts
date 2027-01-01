// NO-RED-BEFORE-IN-THE-JUDGE (CEO 12-29 02:34): «red before the change» is owed by the one feature that ended a red. For every other cell the run without the change
// is a fact for the readers: the scene is green with the change and on main, and two readers name the line that shows the promise.
import type { SimWorldScenario } from '../types.js';
import { withSceneProofs } from './GREEN-BY-SCENE-PROOF.js';

const ID = 'ONLY-A-REPAIR-OWES-A-RED', CHECK = "if (!approval) throw new Error('C1 the approval keeps the evidence');";
const said = (line: string, seen = true) => JSON.stringify({ goal: { covers: 'whole', text: '' }, rows: ['C1', 'E1', 'U1'].map(row => ({ row, seen, line, hole: 'none', text: '' })) });
const small = JSON.stringify({ points: [{ point: 1, line: '', hole: 'edge', text: 'the scene never compares the result' }] });
const real = JSON.stringify({ points: [{ point: 1, line: '', hole: 'critical', text: 'the scene never compares the result' }] });

const run = withSceneProofs(async ({ example, green, yellow, want, ran }) => {
  const passes = { outcome: 'scene-does-not-measure', cause: 'stays green without the product change', without: [ran(true)] } as const;
  const breaks = { outcome: 'cannot-measure', cause: 'the build breaks without the change', without: [{ ...ran(false, 'SyntaxError'), crash: true }] } as const;
  const unstarted = { without: [ran(false, 'sandbox runner exited 1: a note of the program')] } as const;
  const questions: string[] = [], ask = (line: string, word = real) => (question: string): string => { questions.push(question); return question.includes('POINTS that a check list') ? word : said(line); };

  const good = await green('passes-too', { proof: passes, says: ask(CHECK) });
  want('its signature says what happened without the change', !!good.evidence?.includes('the run without it passes too') && good.added.length === 0, good);
  want('the readers are told that it passes too and are asked for the line', questions.length === 2 && questions.every(q => q.includes('this scene also passes without the change: which line then shows that the promise is kept?') && !q.includes('is red, with the red text')), questions.length);
  await green('does-not-load', { proof: breaks, says: ask(CHECK) });
  want('the readers are told that the run said nothing', questions.at(-1)!.includes('the run says NOTHING'), questions.at(-1)!.slice(0, 400));
  await green('did-not-start', { proof: unstarted, says: ask(CHECK) });
  want('a scene that did not start is not told as a red', questions.at(-1)!.includes('the run says NOTHING'), questions.at(-1)!.slice(0, 400));

  await yellow('no-line', /critical gap/u, { proof: passes, says: ask('') });
  await yellow('only-a-comment', /critical gap/u, { proof: passes, says: ask('// the approval keeps the evidence') });
  const talked = await example('no-line-talked-small', { proof: passes, says: ask('', small) });
  want('a second word without a line makes no gap small', talked.status === 'yellow' && talked.signed === 0 && talked.errors.some(e => /without a line of the scene/u.test(e)), talked);
  await yellow('old-reading', /the readers were not told/u, { proof: passes });
  await yellow('not-read', /not read yet/u, { proof: passes, onlyProof: true });
  await yellow('red-on-main', /red on main/u, { proof: { ...passes, outcome: 'main-red', onmain: [ran(false, 'C1')] }, asked: 'without-red' });

  const red = { repairs_red: 'the approval lost its evidence on 12-24' };
  await yellow('repair-passes-too', /stays green without the product change/u, { proof: passes, asked: 'without-red', instead: red });
  await yellow('repair-does-not-load', /could not be measured/u, { proof: breaks, asked: 'without-red', instead: red });
  await yellow('repair-in-words', /stays green without the product change/u, { proof: passes, asked: 'without-red', claim: 'The approval keeps the evidence and is red without the repair' });
  await green('repair-with-its-red', { instead: red });
  await yellow('customer-passes-too', /stays green without the product change/u, { proof: passes, asked: 'without-red', person: true, claim: 'The approval of a customer keeps the evidence' });
  await yellow('money-passes-too', /stays green without the product change/u, { proof: passes, asked: 'without-red', person: true, claim: 'The approval of a payment moves no money' });
  await yellow('customer', /waits for DIRECTOR's reading/u, { claim: 'The approval of a customer keeps the evidence' });
});

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: ID, title: 'Only the repair of a red owes a red: every other cell is read by what its scene looks at', run },
];
