// A cell with only the receipt of its pull request: not signed while its own scene is red in the last night of main, and once signed, one run on
// main stands behind it. Real: the judge's round, its store, the list the nightly run writes. Synthetic: the repository, the runs, the hours.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { readLoans } from '../../../kit/cell-proof/unmeasured.js';
import type { SimWorldScenario } from '../types.js';
import { mainRedCell } from '../../../kit/cell-proof/main-red-list.js';
import { ontoRealBoard, withSceneProofs } from './GREEN-BY-SCENE-PROOF.js';

const PACK = 'src/ux-sim/worlds/packs/supervisors/settled-formula-one.yaml > SETTLED-FORMULA-ONE';
const night = (root: string, failing: Record<string, number>, main: string): void => {
  mkdirSync(join(root, 'gate-desk'), { recursive: true });
  writeFileSync(join(root, 'gate-desk', 'main-suite-known.json'), JSON.stringify({ unmeasured: [], failing, scenes: true }));
  writeFileSync(join(root, 'gate-desk', 'main-suite.jsonl'), `${JSON.stringify({ night: '2026-12-24', main })}\n`);
};
export const run = withSceneProofs(async ({ green, example, want, ran, at: { main, before, born } }) => {
  const hour = (n: number): string => new Date(born + n * 3_600_000).toISOString(), roots = new Map<string, string>();
  const keep = (name: string, failing?: Record<string, number>) => (root: string): void => { roots.set(name, root); if (failing) night(root, failing, main); };
  const behind = (name: string) => readLoans(roots.get(name)!).behind.map(row => row.cell);
  const old = { onlyReceipt: true, now: hour(1) } as const;

  const plain = await example('green-on-main', { ...old, repairs: [], prepare: keep('green-on-main', { 'src/other.test.ts > SETTLED-FORMULA-ONE': 0 }) });
  want('a cell whose scene is not in the list is signed as before, and one run on main is ordered', plain.rounds.join() === 'green' && behind('green-on-main').join() === 'CELL-GREEN-ON-MAIN', plain);
  const none = await example('no-night-yet', { ...old, repairs: [], prepare: keep('no-night-yet') });
  want('without a night on record nothing is held back', none.rounds.join() === 'green', none);
  const was = await example('red-some-nights-ago', { ...old, repairs: [], prepare: keep('red-some-nights-ago', { [PACK]: 2 }) });
  want('a scene that did not fail in the last night does not hold it back', was.rounds.join() === 'green', was);

  let list = '';
  const red = await example('red-on-main', { ...old, repairs: [], prepare: root => { list = root; keep('red-on-main', { [PACK]: 0 })(root); },
    observe: (_root, round) => { if (round === 1) night(list, {}, main); }, later: [{ now: hour(1.2) }, { now: hour(1.4) }] });
  want('a cell whose own scene is red on main is not signed, says why, and is signed as soon as the list no longer names it',
    red.rounds.join() === 'yellow,yellow,green' && red.why.some(why => /its own scene supervisors\/SETTLED-FORMULA-ONE is red on main \(nightly run 2026-12-24/u.test(why)), red);
  const repair = await example('landed-after-that-night', { ...old, repairs: [], prepare: root => { roots.set('landed-after-that-night', root); night(root, { [PACK]: 0 }, before); } });
  want('a repair that landed after that night does not wait for the next one', repair.rounds.join() === 'green', repair);
  const broken = await example('list-cannot-be-read', { ...old, repairs: [], prepare: root => { night(root, { [PACK]: 0 }, 'f'.repeat(40)); } });
  want('a list that cannot be read stops nobody', broken.rounds.join() === 'green', broken);
  await green('a-held-proof-is-newer', { prepare: root => night(root, { [PACK]: 0 }, main) });

  const repairs: string[] = [], afterRed = await example('red-behind', { ...old, repairs, prepare: keep('red-behind'),
    later: [{ now: hour(2), then: { main, outcome: 'main-red', onmain: [ran(false, 'C1 the approval keeps the evidence')] } }, { now: hour(2.2) }] });
  want('a red run behind the signature opens one repair and takes nothing back', afterRed.rounds.join() === 'green,green,green' && repairs.join() === 'SETTLED-FORMULA-ONE' && !behind('red-behind').length, { afterRed, repairs });
  let refused = '';
  try { ontoRealBoard(join(roots.get('red-behind')!, 'board'), mainRedCell('MAIN-RED-SETTLED-FORMULA-ONE', { scene: 'SETTLED-FORMULA-ONE', world: 'supervisors', verdicts: ['red'], reasons: ['the approval lost its evidence'] }, 'OP', 'The run behind a signature was red', 'CELL-RED-BEHIND')); }
  catch (e) { refused = e instanceof Error ? e.message : String(e); }
  want('the board takes the repair', refused === '', refused);
  const calm: string[] = [], afterGreen = await example('green-behind', { ...old, repairs: calm, prepare: keep('green-behind'),
    later: [{ now: hour(2), then: { main, outcome: 'scene-does-not-measure', without: [ran(true)] } }] });
  want('a green run on main ends the order, also when it proves nothing about the change', afterGreen.rounds.join() === 'green,green' && !calm.length && !behind('green-behind').length, { afterGreen, calm });
  const late = await example('never-measured', { ...old, repairs: calm, prepare: keep('never-measured'), later: [{ now: hour(20) }, { now: hour(26) }] });
  want('no answer in a day ends the order, and the green stays', late.rounds.join() === 'green,green,green' && !calm.length && !behind('never-measured').length, late);
});

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: 'THE-OLD-ROAD-ASKS-MAIN', title: 'A green that rests on the receipt of a pull request asks main: not while its scene is red there, and one run stands behind it', run },
];
