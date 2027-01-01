// 12-29: 499 cells asked for the repair of a failure whose whole record says that something waits. They end as done, never green; a cell with a real failure stays.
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
const proof = { kind: 'sim', ref: 'supervisors/A-CELL-MADE-OF-A-WAIT-ENDS', status: 'exists', driver: 'real' };
const contract = { contract: 'goal-contract@1', goal: 'It works', sim: { device: 'supervisors', status: 'exists' }, core: [{ id: 'C1', claim: 'It works', security4: 'none', proof }], edges: [{ id: 'E1', case: 'An edge', expect: 'pinned', proof }], universe: [{ id: 'U1', universe: 'test', event: 'It runs', proof }] };
const inbox = [{ id: 'WAIT', line: 'busy-files' }, { id: 'SPACED', line: ' in-queue  ' }, { id: 'REAL', line: 'TypeError: x is not a function' }, { id: 'LONGER', line: 'busy-files and then the check died' },
  { id: 'WORKED', line: 'held' }, { id: 'MIXED', line: 'held' }, { id: 'OTHER', cell: 'FAIL-STRUCT-MIXED', line: 'disk is full' }, { id: 'SIGNED', line: 'held' }, { id: 'INTO', line: 'held' }];
for (const id of ['WAIT', 'SPACED', 'REAL', 'LONGER', 'WORKED', 'MIXED', 'SIGNED', 'INTO', 'NO-RECORD']) addItem(V, { id: 'FAIL-STRUCT-' + id, title: id, doneCriterion: 'it works', body: id, contract }, 'SIM');
addItem(V, { id: 'ROOT', title: 'ROOT', doneCriterion: 'it works', body: 'ROOT', contract }, 'SIM');
setItem(V, 'FAIL-STRUCT-WORKED', { evidence: 'work in #777' }, 'OP');
const at = id => listChecklist(V).items.find(i => i.id === 'FAIL-STRUCT-' + id), o = { by: 'OP', limit: 99, dryRun: false, now, records: () => inbox };
const rows = [...['WAIT', 'SPACED', 'REAL', 'LONGER', 'WORKED', 'MIXED', 'NO-RECORD'].map(id => ({ cell: 'FAIL-STRUCT-' + id, past: true, why: 'the record only says that something waits' })), { cell: 'FAIL-STRUCT-INTO', into: 'ROOT', why: 'x' }];
const folds = readFolds(rows.map(r => JSON.stringify(r)).join('\n'));
const dry = foldMailCells(V, folds, { ...o, dryRun: true });
want('a dry run says two and writes nothing', dry.filter(r => r.folded).length === 2 && at('WAIT').status === 'yellow' && !at('WAIT').evidence, dry);
want('no seat but OP can end them', /Only OP/.test(said(() => foldMailCells(V, folds, { ...o, by: 'HAND-01' }))) && at('WAIT').status === 'yellow', at('WAIT').status);
const blind = foldMailCells(V, folds, { ...o, records: undefined });
want('without the inbox nothing ends', blind.every(r => !r.folded) && at('WAIT').status === 'yellow', blind);
const did = foldMailCells(V, folds, o), why = id => did.find(r => r.cell === 'FAIL-STRUCT-' + id)?.why ?? 'nothing said';
for (const id of ['WAIT', 'SPACED']) want(id + ' is done, never green, with its reason and the way back', at(id).status === 'done' && /not a green cell/.test(at(id).evidence) && /only says that something waits/.test(at(id).evidence) && /--status yellow/.test(at(id).evidence), at(id));
for (const [id, word] of [['REAL', /names a failure: TypeError/], ['LONGER', /names a failure/], ['MIXED', /names a failure: disk is full/], ['WORKED', /#777/], ['NO-RECORD', /not in the inbox/], ['INTO', /only as past/]])
  want(id + ' stays open and says why', at(id).status === 'yellow' && word.test(why(id)), [at(id).status, why(id)]);
want('the history of the cell is kept', listChecklist(V).history.some(h => h.id === 'FAIL-STRUCT-WAIT' && h.from === 'yellow' && h.to === 'done'), listChecklist(V).history.slice(-3));
want('no other write can end such a cell', ['done', 'green'].every(status => /judge/.test(said(() => setItem(V, 'FAIL-STRUCT-SIGNED', { status }, 'OP')))), at('SIGNED').status);
want('the way back works', (setItem(V, 'FAIL-STRUCT-WAIT', { status: 'yellow' }, 'OP'), at('WAIT').status === 'yellow'), at('WAIT').status);
console.log(failures.join('\u2028'));
`;

const run: SimWorldScenario['run'] = async ctx => {
  const r = spawnSync(process.execPath, ['-e', script, ctx.universeRoot], { cwd: resolve(import.meta.dir, '../../../..'), encoding: 'utf8', timeout: 90_000, env: { ...process.env, ELANOUS_STATE_DIR: ctx.universeRoot, ELANOUS_STATE_DIR_SOURCE: 'explicit' } });
  const said = r.status === 0 ? r.stdout.trim() : `the door stopped: ${r.stderr.slice(-1500)}`;
  return said ? { ok: false, diff: said } : { ok: true };
};
export const simWorldScenarios: readonly SimWorldScenario[] = [{ id: 'A-CELL-MADE-OF-A-WAIT-ENDS', title: 'A cell made of a record that only says «this waits» ends as done and never green', run }];
