// A cell that was made of one letter ends as done, never green, after the cell the letter is about says that it holds it. The board is the product's own.
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import type { SimWorldScenario } from '../types.js';

const script = String.raw`
import { setElanousConfigDir } from './src/elanous-config-dir.ts';
import { foldMailCells, readFolds } from './src/release-loop/fold-mail.ts';
import { addItem, listChecklist, setItem } from './src/release-loop/checklist.ts';
const failures = [], V = '9.9.9', now = () => new Date('2026-12-25T00:00:00Z');
setElanousConfigDir(process.argv[1]);
const want = (label, yes, seen) => { if (!yes) failures.push(label + ': expected true, observed ' + JSON.stringify(seen)); };
const said = run => { try { run(); return ''; } catch (e) { return String(e.message); } };
const proof = { kind: 'sim', ref: 'supervisors/FOLD-MAIL-CELLS', status: 'exists', driver: 'real' };
const contract = { contract: 'goal-contract@1', goal: 'It works', sim: { device: 'supervisors', status: 'exists' }, core: [{ id: 'C1', claim: 'It works', security4: 'none', proof }], edges: [{ id: 'E1', case: 'An edge', expect: 'pinned', proof }], universe: [{ id: 'U1', universe: 'test', event: 'It runs', proof }] };
for (const id of ['TC-MAIL-1', 'TC-MAIL-2', 'TC-MAIL-3', 'TC-MAIL-4', 'TC-MAIL-5', 'TC-MAIL-6', 'TC-MAIL-7-REST-C1', 'FU-EDGE-TC-MAIL-8', 'ROOT', 'ENDED', 'ORDINARY']) addItem(V, { id, title: id, doneCriterion: 'it works', body: id, contract });
setItem(V, 'ROOT', { evidence: 'what it had' }, 'OP'); setItem(V, 'TC-MAIL-4', { evidence: 'work in #777' }, 'OP');
const at = id => listChecklist(V).items.find(i => i.id === id), o = { by: 'OP', limit: 99, dryRun: false, now };
const folds = readFolds([
  { cell: 'TC-MAIL-1', into: 'ROOT', why: 'the same words' }, { cell: 'TC-MAIL-2', past: true, why: 'a reminder of last week' }, { cell: 'TC-MAIL-3', into: 'NOWHERE', why: 'x' },
  { cell: 'TC-MAIL-4', into: 'ROOT', why: 'x' }, { cell: 'TC-MAIL-5', into: 'TC-MAIL-1', why: 'x' }, { cell: 'TC-MAIL-7-REST-C1', into: 'ROOT', why: 'a piece of it' },
  { cell: 'FU-EDGE-TC-MAIL-8', into: 'ROOT', why: 'x' }, { cell: 'ORDINARY', past: true, why: 'x' }].map(r => JSON.stringify(r)).join('\n'));
const dry = foldMailCells(V, folds, { ...o, dryRun: true });
want('a dry run writes nothing', dry.filter(r => r.folded).length === 3 && at('TC-MAIL-1').status === 'yellow' && at('ROOT').evidence === 'what it had', dry);
want('only as many as asked', foldMailCells(V, folds, { ...o, dryRun: true, limit: 1 }).filter(r => r.folded).length === 1, 'more');
want('no seat but OP can fold, and nothing is written first', /Only OP/.test(said(() => foldMailCells(V, folds, { ...o, by: 'HAND-01' }))) && at('TC-MAIL-2').status === 'yellow' && at('ROOT').evidence === 'what it had', at('ROOT'));
const did = foldMailCells(V, folds, o), why = id => did.find(r => r.cell === id)?.why ?? 'nothing said';
want('the letter that names a cell ends there, never green', at('TC-MAIL-1').status === 'done' && /folded into ROOT/.test(at('TC-MAIL-1').evidence) && /not a green cell/.test(at('TC-MAIL-1').evidence) && /--status yellow/.test(at('TC-MAIL-1').evidence), at('TC-MAIL-1'));
want('a piece of a letter too', at('TC-MAIL-7-REST-C1').status === 'done', at('TC-MAIL-7-REST-C1'));
want('the letter whose time has passed ends with its reason', at('TC-MAIL-2').status === 'done' && /a reminder of last week/.test(at('TC-MAIL-2').evidence), at('TC-MAIL-2'));
want('the receiving cell keeps what it had, names its letters and stays open', at('ROOT').status === 'yellow' && at('ROOT').evidence.startsWith('what it had') && /letters folded in: TC-MAIL-1 TC-MAIL-7-REST-C1/.test(at('ROOT').evidence), at('ROOT'));
for (const [id, word] of [['TC-MAIL-3', /not on this board/], ['TC-MAIL-4', /#777/], ['TC-MAIL-5', /being folded itself/], ['FU-EDGE-TC-MAIL-8', /not a cell made of one letter/], ['ORDINARY', /not a cell made of one letter/]])
  want(id + ' stays open and says why', at(id).status === 'yellow' && word.test(why(id)), [at(id).status, why(id)]);
foldMailCells(V, readFolds(JSON.stringify({ cell: 'TC-MAIL-6', past: true, why: 'x' })), o);
const late = foldMailCells(V, [{ cell: 'TC-MAIL-5', into: 'TC-MAIL-6', why: 'x' }], o);
want('nothing goes into a cell that has ended', !late[0].folded && at('TC-MAIL-5').status === 'yellow' && /is done/.test(late[0].why), late);
want('no other write can end such a cell', ['done', 'green'].every(status => /judge/.test(said(() => setItem(V, 'TC-MAIL-5', { status }, 'OP')))), at('TC-MAIL-5').status);
want('the way back works', (setItem(V, 'TC-MAIL-1', { status: 'yellow' }, 'OP'), at('TC-MAIL-1').status === 'yellow'), at('TC-MAIL-1').status);
want('a line without a reason or a place is refused', [{ cell: 'TC-MAIL-5', past: true }, { cell: 'TC-MAIL-5', why: 'x' }].every(r => /is no fold/.test(said(() => readFolds(JSON.stringify(r))))), 'taken');
want('a cell named twice is refused', /named twice/.test(said(() => readFolds([1, 2].map(() => JSON.stringify({ cell: 'TC-MAIL-5', past: true, why: 'x' })).join('\n')))), 'taken');
want('a second run does not write the letters again', (foldMailCells(V, [{ cell: 'TC-MAIL-1', into: 'ROOT', why: 'again' }], o), at('TC-MAIL-1').status === 'done' && at('ROOT').evidence.split('TC-MAIL-1 ').length === 2), at('ROOT').evidence);
console.log(failures.join('\u2028'));
`;

const run: SimWorldScenario['run'] = async ctx => {
  const r = spawnSync(process.execPath, ['-e', script, ctx.universeRoot], { cwd: resolve(import.meta.dir, '../../../..'), encoding: 'utf8', timeout: 90_000, env: { ...process.env, ELANOUS_STATE_DIR: ctx.universeRoot, ELANOUS_STATE_DIR_SOURCE: 'explicit' } });
  const said = r.status === 0 ? r.stdout.trim() : `the door stopped: ${r.stderr.slice(-1500)}`;
  return said ? { ok: false, diff: said } : { ok: true };
};
export const simWorldScenarios: readonly SimWorldScenario[] = [{ id: 'FOLD-MAIL-CELLS', title: 'A cell made of one letter ends in the cell the letter is about, as done and never green', run }];
