// 12-31: 614 cells asked only that the scene of another cell be written, and that scene stood on main. Such an order ends as done, never green, once the scene passed there.
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import type { SimWorldScenario } from '../types.js';

const script = String.raw`
import { setElanousConfigDir } from './src/elanous-config-dir.ts';
import { foldMailCells, readFolds } from './src/release-loop/fold-mail.ts';
import { addItem, listChecklist, setItem } from './src/release-loop/checklist.ts';
const failures = [], V = '9.9.9', now = () => new Date('2026-12-29T00:00:00Z');
setElanousConfigDir(process.argv[1]);
const want = (label, yes, seen) => { if (!yes) failures.push(label + ': expected true, observed ' + JSON.stringify(seen)); };
const said = run => { try { run(); return ''; } catch (e) { return String(e.message); } };
const proof = { kind: 'sim', ref: 'supervisors/A-SCENE-ORDER-ENDS-WITH-ITS-SCENE', status: 'exists', driver: 'real' };
const contract = { contract: 'goal-contract@1', goal: 'It works', sim: { device: 'supervisors', status: 'exists' }, core: [{ id: 'C1', claim: 'It works', security4: 'none', proof }], edges: [{ id: 'E1', case: 'An edge', expect: 'pinned', proof }], universe: [{ id: 'U1', universe: 'test', event: 'It runs', proof }] };
const MAIN = 'a'.repeat(40), run = (scene, more = {}) => ({ scene, main: MAIN, host: 'server-1', passed: true, ...more });
const refTo = ref => ({ ...contract, core: [{ id: 'C1', claim: 'It works', security4: 'none', proof: { ...proof, ref, status: 'new' } }], edges: [{ ...contract.edges[0], proof: { ...proof, ref, status: 'new' } }], universe: [{ ...contract.universe[0], proof: { ...proof, ref, status: 'new' } }] });
const order = (key, goal, scene = 'land/' + goal) => addItem(V, { id: 'SCENE-AUTHOR-' + key, title: 'Author ' + scene + ' for ' + goal, doneCriterion: 'it works', body: key, contract }, 'SIM');
for (const goal of ['GOAL-A', 'GOAL-B', 'GOAL-C', 'GOAL-D', 'GOAL-E', 'GOAL-F', 'GOAL-G']) addItem(V, { id: goal, title: goal, doneCriterion: 'it works', body: goal, contract: refTo(goal === 'GOAL-B' ? 'land/ANOTHER' : 'land/' + goal) }, 'SIM');
const KEY = { A: 'A1', B: 'B1', C: 'C1', D: 'D1', E: 'E1', F: 'F1', G: 'AB', H: 'AC' };
for (const g of ['A', 'B', 'C', 'D', 'E', 'F', 'G']) order(KEY[g], 'GOAL-' + g);
order(KEY.H, 'GOAL-A');
setItem(V, 'SCENE-AUTHOR-F1', { evidence: 'work in #777' }, 'OP');
const at = id => listChecklist(V).items.find(i => i.id === id), cell = g => at('SCENE-AUTHOR-' + KEY[g]);
const onMain = scene => scene === 'land/GOAL-D' ? 'changed' : scene === 'land/GOAL-E' ? 'not on main' : 'same';
const o = { by: 'OP', limit: 99, dryRun: false, now, onMain, here: 'hq' };
const row = (g, more = {}) => ({ cell: 'SCENE-AUTHOR-' + KEY[g], into: 'GOAL-' + g, why: 'its scene stands on main', run: run('land/GOAL-' + g), ...more });
const rows = [row('A'), row('B'), row('C', { run: run('land/GOAL-C', { passed: false }) }), row('D'), row('E'), row('F'), row('G', { run: run('land/GOAL-G', { host: 'hq' }) }), row('H', { into: 'GOAL-C', run: run('land/GOAL-C') })];
const folds = readFolds(rows.map(r => JSON.stringify(r)).join('\n'));
const dry = foldMailCells(V, folds, { ...o, dryRun: true });
want('a dry run says one and writes nothing', dry.filter(r => r.folded).length === 1 && cell('A').status === 'yellow', dry);
want('without a look at main nothing ends', foldMailCells(V, folds, { ...o, onMain: undefined }).every(r => !r.folded) && cell('A').status === 'yellow', cell('A').status);
const did = foldMailCells(V, folds, o), why = g => did.find(r => r.cell === 'SCENE-AUTHOR-' + KEY[g])?.why ?? 'nothing said';
want('the order ends as done, never green, with the run and the way back', cell('A').status === 'done' && /not a green cell/.test(cell('A').evidence) && /land\/GOAL-A passed on server-1 at main aaaaaaaaaaaa/.test(cell('A').evidence) && /--status yellow/.test(cell('A').evidence), cell('A'));
want('the cell it was written for stays open and names the order', at('GOAL-A').status === 'yellow' && /SCENE-AUTHOR-A1/.test(at('GOAL-A').evidence), at('GOAL-A'));
for (const [g, word] of [['B', /not judged by land\/GOAL-B/], ['C', /no passed run/], ['D', /changed on main/], ['E', /not on main/], ['F', /#777/], ['G', /no passed run/], ['H', /its title names: GOAL-A/]])
  want(g + ' stays open and says why', cell(g).status === 'yellow' && word.test(why(g)), [cell(g).status, why(g)]);
want('the way back works', (setItem(V, 'SCENE-AUTHOR-A1', { status: 'yellow' }, 'OP'), cell('A').status === 'yellow'), cell('A').status);
console.log(failures.join('\u2028'));
`;

const run: SimWorldScenario['run'] = async ctx => {
  const r = spawnSync(process.execPath, ['-e', script, ctx.universeRoot], { cwd: resolve(import.meta.dir, '../../../..'), encoding: 'utf8', timeout: 90_000, env: { ...process.env, ELANOUS_STATE_DIR: ctx.universeRoot, ELANOUS_STATE_DIR_SOURCE: 'explicit' } });
  const said = r.status === 0 ? r.stdout.trim() : `the door stopped: ${r.stderr.split('\n').join(' ').slice(-1200)}`;
  return said ? { ok: false, diff: said } : { ok: true };
};
export const simWorldScenarios: readonly SimWorldScenario[] = [{ id: 'A-SCENE-ORDER-ENDS-WITH-ITS-SCENE', title: 'The order to write a scene ends when that scene passes on main and judges the cell it was written for', run }];
