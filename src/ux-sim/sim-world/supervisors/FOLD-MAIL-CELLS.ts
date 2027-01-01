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
const RUN = { scene: 'supervisors/FOLD-MAIL-CELLS', main: 'a'.repeat(40), host: 'spot-1', passed: true }, onMain = scene => scene === 'supervisors/CHANGED' ? 'changed' : 'same';
for (const id of ['POST-LAND-CORE-1', 'POST-LAND-CORE-2', 'POST-LAND-CORE-3', 'POST-LAND-CORE-4', 'POST-LAND-CORE-5']) addItem(V, { id, title: 'Repair what the review found', doneCriterion: 'it works', body: id,
  contract: id.endsWith('4') ? { ...contract, core: [{ ...contract.core[0], security4: 'data-loss' }] } : contract });
const ended = foldMailCells(V, [{ cell: 'POST-LAND-CORE-1', past: true, why: 'the finding is not true', run: RUN }, { cell: 'POST-LAND-CORE-2', past: true, why: 'x' }, { cell: 'POST-LAND-CORE-3', past: true, why: 'x', run: { ...RUN, scene: 'supervisors/CHANGED' } },
  { cell: 'POST-LAND-CORE-4', past: true, why: 'x', run: RUN }, { cell: 'POST-LAND-CORE-5', past: true, why: 'x', run: { ...RUN, passed: false } }], { ...o, onMain, here: 'hq' });
want('a finding that a scene on main shows gone ends, never green', at('POST-LAND-CORE-1').status === 'done' && /passed on spot-1 at main aaaaaaaaaaaa/.test(at('POST-LAND-CORE-1').evidence) && /--status yellow/.test(at('POST-LAND-CORE-1').evidence), ended);
want('one without a run, with a changed scene, a red run or a sensitive finding stays open', [2, 3, 4, 5].every(n => at('POST-LAND-CORE-' + n).status === 'yellow'), ended);
const at0 = Date.now(), night = { night: 'n', main: 'b'.repeat(40), at: new Date(at0 + 60_000).toISOString(), failing: ['src/b.test.ts > it breaks'], unmeasured: new Set(['src/c.test.ts']), packs: [] };
for (const [n, file] of [['A1', 'src/a.test.ts'], ['A2', 'src/b.test.ts'], ['A3', 'src/c.test.ts'], ['A4', 'src/d.ts'], ['A5', 'src/a.test.ts'], ['A6', 'src/a.test.ts']]) addItem(V, { id: 'CAUSE-ELSEWHERE-' + n, title: 'The cause that the repair of #7 found in ' + file, doneCriterion: 'it works', body: n,
  contract: n === 'A5' ? { ...contract, core: [{ ...contract.core[0], security4: 'authz' }] } : contract });
const cause = n => ({ cell: 'CAUSE-ELSEWHERE-' + n, past: true, why: 'main runs it green' }), causes = foldMailCells(V, ['A1', 'A2', 'A3', 'A4', 'A5'].map(cause), { ...o, mainNight: () => night });
want('a cause in a test that main runs green ends', at('CAUSE-ELSEWHERE-A1').status === 'done', causes);
want('a red one, an unmeasured one, a product file and a sensitive one stay open', ['A2', 'A3', 'A4', 'A5'].every(n => at('CAUSE-ELSEWHERE-' + n).status === 'yellow') && /red on main: src\/b/.test(causes.find(r => r.cell.endsWith('A2')).why), causes);
const early = foldMailCells(V, [cause('A6')], { ...o, mainNight: () => ({ ...night, at: new Date(at0 - 60_000).toISOString() }) });
want('a run from before the cell was made proves nothing', at('CAUSE-ELSEWHERE-A6').status === 'yellow' && /since it was made/.test(early[0].why), early);
for (const [id, body] of [['HOT-FILE-SPLIT-A-1', 'many edit this file'], ['JUDGE-UP-OTHER-1', 'refused often'], ['CLEAR-FU-5', '{"edge":["an advice"]}'], ['CLEAR-FU-6', '{"edge":["the customer is charged twice"]}'], ['CLEAR-FU-7', 'x'], ['REMEASURE-A', 'doubted']]) addItem(V, { id, title: id, doneCriterion: 'it works', body, contract });
setItem(V, 'CLEAR-FU-7', { evidence: 'work in #778' }, 'OP');
const left = foldMailCells(V, ['HOT-FILE-SPLIT-A-1', 'JUDGE-UP-OTHER-1', 'CLEAR-FU-5', 'CLEAR-FU-6', 'CLEAR-FU-7', 'REMEASURE-A'].map(cell => ({ cell, past: true, why: 'its writer makes no cells any more' })), o);
want('what an ended writer left ends', ['HOT-FILE-SPLIT-A-1', 'JUDGE-UP-OTHER-1', 'CLEAR-FU-5'].every(id => at(id).status === 'done' && /--status yellow/.test(at(id).evidence)), left);
want('one about a customer, one with work and a doubted green stay open', ['CLEAR-FU-6', 'CLEAR-FU-7', 'REMEASURE-A'].every(id => at(id).status === 'yellow'), left);
const { bodiesAtWork } = await import('./src/kit/fleet-conductor/at-work.ts'), { mkdirSync, writeFileSync } = await import('node:fs'), folder = process.argv[1] + '/loop-agents/fleet-conductor';
const marked = level => ({ ...contract, core: [{ ...contract.core[0], security4: level }] }), LATER = '9.9.10';
for (const [id, c, title] of [['OLD-1', contract], ['OLD-2', contract], ['OLD-3', contract], ['OLD-4', contract], ['OLD-5', contract], ['OLD-6', contract], ['OLD-7', contract], ['OLD-8', contract], ['OLD-9', contract], ['OLD-MONEY', contract, 'It asks before it spends credits'], ['OLD-AUTH', marked('authz')], ['OLD-UNKNOWN', marked('unknown')], ['OLD-BARE', undefined],
  ['OLD-MONEY-2', contract, 'It asks before it spends credits'], ['NEW', contract], ['NEW-UNKNOWN', marked('unknown')], ['NEW-AUTH', marked('authz')]]) addItem(V, { id, title: title ?? id, doneCriterion: 'it works', body: id, ...(c ? { contract: c } : {}) });
addItem(V, { id: 'WAITS', title: 'waits', doneCriterion: 'it works', body: 'x', contract }); setItem(V, 'WAITS', { predecessors: ['OLD-9'] }, 'OP'); setItem(V, 'OLD-1', { evidence: 'tried in #901' }, 'OP'); setItem(V, 'OLD-2', { evidence: 'tried in #902' }, 'OP'); setItem(V, 'OLD-3', { owner: 'HAND-02' }, 'OP');
addItem(LATER, { id: 'NEW-LATER', title: 'later', doneCriterion: 'it works', body: 'x', contract }); addItem('9.9.8', { id: 'NEW-EARLIER', title: 'earlier', doneCriterion: 'it works', body: 'x', contract });
want('a ledger that cannot be read is not «nobody»', bodiesAtWork(process.argv[1]) === null, 'read');
mkdirSync(folder, { recursive: true }); writeFileSync(folder + '/ledger.json', JSON.stringify({ goals: { 'OLD-4': { id: 'OLD-4', status: 'placed', host: 'spot-4' }, 'OLD-1': { id: 'OLD-1', status: 'verified', host: 'spot-1' } }, batches: { b: { id: 'b', state: 'harvested', host: 'spot-1', goals: ['OLD-1'] } } }));
const bodies = bodiesAtWork(process.argv[1]), GH = { atWork: id => bodies ? bodies.get(id) ?? '' : null, openPrs: id => id === 'OLD-5' ? [905] : id === 'OLD-6' ? null : [], prNow: n => n === 901 ? 'CLOSED' : 'MERGED' };
const anew = (cell, into, more = {}) => ({ cell, into, replaced: true, why: 'the new one asks for the right thing', ...more }), rows = [anew('OLD-1', 'NEW'), anew('OLD-2', 'NEW'), anew('OLD-3', 'NEW'), anew('OLD-4', 'NEW'), anew('OLD-5', 'NEW'), anew('OLD-6', 'NEW'), anew('OLD-7', 'NEW-LATER', { on: LATER }), anew('OLD-8', 'NEW-EARLIER', { on: '9.9.8' }), anew('OLD-9', 'NEW'),
  anew('OLD-MONEY', 'NEW-AUTH'), anew('OLD-MONEY-2', 'NEW'), anew('OLD-AUTH', 'NEW-UNKNOWN'), anew('OLD-UNKNOWN', 'NEW'), anew('OLD-BARE', 'NEW')];
want('a dry run of it writes nothing', foldMailCells(V, readFolds(rows.map(r => JSON.stringify(r)).join('\n')), { ...o, ...GH, dryRun: true }).filter(r => r.folded).length === 3 && at('OLD-1').status === 'yellow' && !at('NEW').evidence, at('OLD-1'));
const swapped = foldMailCells(V, rows, { ...o, ...GH }), told = id => swapped.find(r => r.cell === id)?.why ?? 'nothing said', later = () => listChecklist(LATER).items.find(i => i.id === 'NEW-LATER');
want('a cell written anew takes the place of the old one: done, never green, and each names the other', at('OLD-1').status === 'done' && /replaced by NEW · on the word of OP · the new one asks/.test(at('OLD-1').evidence) && /not a green cell · undo: .*OLD-1 --version 9.9.9 --status yellow/.test(at('OLD-1').evidence) && at('NEW').status === 'yellow' && at('NEW').evidence === 'takes the place of: OLD-1', [at('OLD-1'), at('NEW').evidence, told('OLD-1')]);
want('the new one may stand on a later version', at('OLD-7').status === 'done' && /replaced by NEW-LATER \(9\.9\.10\)/.test(at('OLD-7').evidence) && later().evidence === 'takes the place of: OLD-7', [told('OLD-7'), later()]);
want('a sensitive one ends only in one that is marked so, on the word of OP', at('OLD-MONEY').status === 'done' && /replaced by NEW-AUTH · sensitive, on the word of OP/.test(at('OLD-MONEY').evidence), told('OLD-MONEY'));
for (const [id, word] of [['OLD-2', /#902 was made/], ['OLD-3', /HAND-02 holds/], ['OLD-4', /works on it: spot-4/], ['OLD-5', /#905 for it is open/], ['OLD-6', /did not say/], ['OLD-8', /no later version/], ['OLD-9', /WAITS waits/], ['OLD-MONEY-2', /not marked so/], ['OLD-AUTH', /not marked so/], ['OLD-UNKNOWN', /not marked so/], ['OLD-BARE', /not marked so/]])
  want(id + ' stays open and says why', at(id).status === 'yellow' && word.test(told(id)), [at(id).status, told(id)]);
want('nothing asked is nothing known', /could not be read/.test(foldMailCells(V, [anew('OLD-8', 'NEW')], { ...o, openPrs: () => [] })[0].why) && at('OLD-8').status === 'yellow', at('OLD-8'));
const { Database } = await import('bun:sqlite'), exec = Database.prototype.exec; let writes = 0;
addItem(V, { id: 'ROOT-2', title: 'the other cell' });
const many = Array.from({ length: 60 }, (_, i) => 'TC-MAIL-9' + String(i).padStart(3, '0'));
for (const id of many) addItem(V, { id, title: 'a letter' });
Database.prototype.exec = function (...a) { if (a[0] === 'BEGIN IMMEDIATE') writes++; return exec.apply(this, a); };
const all = foldMailCells(V, many.map((cell, i) => i % 2 ? { cell, into: 'ROOT-2', why: 'the same words' } : { cell, past: true, why: 'its time has passed' }), { ...o, limit: 60 });
Database.prototype.exec = exec;
want('sixty letters are all ended', all.filter(r => r.folded).length === 60 && many.every(id => at(id).status === 'done'), all.filter(r => !r.folded));
want('and not with one write of the whole board for each', writes > 0 && writes < 12, writes);
console.log(failures.join('\u2028'));
`;

const run: SimWorldScenario['run'] = async ctx => {
  const r = spawnSync(process.execPath, ['-e', script, ctx.universeRoot], { cwd: resolve(import.meta.dir, '../../../..'), encoding: 'utf8', timeout: 90_000, env: { ...process.env, ELANOUS_STATE_DIR: ctx.universeRoot, ELANOUS_STATE_DIR_SOURCE: 'explicit' } });
  const said = r.status === 0 ? r.stdout.trim() : `the door stopped: ${r.stderr.slice(-1500)}`;
  return said ? { ok: false, diff: said } : { ok: true };
};
export const simWorldScenarios: readonly SimWorldScenario[] = [{ id: 'FOLD-MAIL-CELLS', title: 'A cell made of one letter ends in the cell the letter is about, as done and never green', run }];
