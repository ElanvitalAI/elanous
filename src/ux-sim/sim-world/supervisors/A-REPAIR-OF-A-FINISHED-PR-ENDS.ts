// 12-31: 178 open cells asked for a repair of the head of a pull request that had landed or was closed. They end as done, never green, by what GitHub says now.
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import type { SimWorldScenario } from '../types.js';

const script = String.raw`
import { setElanousConfigDir } from './src/elanous-config-dir.ts';
import { foldMailCells, readFolds } from './src/release-loop/fold-mail.ts';
import { addItem, listChecklist, setItem } from './src/release-loop/checklist.ts';
const failures = [], V = '9.9.9', now = () => new Date('2026-12-31T00:00:00Z');
setElanousConfigDir(process.argv[1]);
const want = (label, yes, seen) => { if (!yes) failures.push(label + ': expected true, observed ' + JSON.stringify(seen)); };
const proof = { kind: 'sim', ref: 'supervisors/A-REPAIR-OF-A-FINISHED-PR-ENDS', status: 'exists', driver: 'real' };
const contract = { contract: 'goal-contract@1', goal: 'It works', sim: { device: 'supervisors', status: 'exists' }, core: [{ id: 'C1', claim: 'It works', security4: 'none', proof }], edges: [{ id: 'E1', case: 'An edge', expect: 'pinned', proof }], universe: [{ id: 'U1', universe: 'test', event: 'It runs', proof }] };
const add = (id, title, evidence) => { addItem(V, { id, title, doneCriterion: 'it works', body: id, contract }, 'SIM'); if (evidence) setItem(V, id, { evidence }, 'OP'); return id; };
const ends = [add('LAND-REPAIR-101', 'land repair #101: merge-conflict', '#101'), add('LAND-REPAIR-102-CLASH-1226', 'land repair #102: its clash with main'), add('LAND-REPAIR-101-SCENE-APP-1226', 'land repair #101: seen in the app'), add('LAND-REPAIR-102', 'land repair #102: no-receipt')];
const stays = [[add('LAND-REPAIR-103', 'land repair #103: merge-conflict'), /#103 is open/], [add('LAND-REPAIR-104', 'land repair #104: merge-conflict'), /did not say/], [add('LAND-REPAIR-105', 'land repair #105: review-must-fix'), /review finding/],
  [add('LAND-REPAIR-102-SCENE-APP-1226', 'land repair #102: seen in the app'), /may be on main/], [add('LAND-REPAIR-101-REST-REMAINING', 'REMAINING: remaining piece'), /not a cell made of one letter/], [add('LAND-REPAIR-106', 'land repair #106: pregate-red', 'work in #777'), /#777/]];
const STATE = { 101: 'CLOSED', 102: 'MERGED', 103: 'OPEN', 105: 'MERGED', 106: 'CLOSED' }, prNow = pr => STATE[pr] ?? null;
const at = id => listChecklist(V).items.find(i => i.id === id), all = [...ends, ...stays.map(s => s[0])];
const folds = readFolds(all.map(cell => JSON.stringify({ cell, past: true, why: 'its pull request is over' })).join('\n')), o = { by: 'OP', limit: 99, dryRun: false, now, prNow };
const dry = foldMailCells(V, folds, { ...o, dryRun: true });
want('a dry run says four and writes nothing', dry.filter(r => r.folded).length === 4 && at(ends[0]).status === 'yellow', dry);
want('without GitHub nothing ends', foldMailCells(V, folds, { ...o, prNow: undefined }).every(r => !r.folded) && at(ends[0]).status === 'yellow', at(ends[0]).status);
const did = foldMailCells(V, folds, o);
for (const id of ends) want(id + ' ends as done, never green, with the way back', at(id).status === 'done' && /not a green cell/.test(at(id).evidence) && /--status yellow/.test(at(id).evidence), at(id));
for (const [id, word] of stays) want(id + ' stays open and says why', at(id).status === 'yellow' && word.test(did.find(r => r.cell === id).why), did.find(r => r.cell === id));
want('the way back works', (setItem(V, ends[0], { status: 'yellow' }, 'OP'), at(ends[0]).status === 'yellow'), at(ends[0]).status);
console.log(failures.join('\u2028'));
`;

const run: SimWorldScenario['run'] = async ctx => {
  const r = spawnSync(process.execPath, ['-e', script, ctx.universeRoot], { cwd: resolve(import.meta.dir, '../../../..'), encoding: 'utf8', timeout: 90_000, env: { ...process.env, ELANOUS_STATE_DIR: ctx.universeRoot, ELANOUS_STATE_DIR_SOURCE: 'explicit' } });
  const said = r.status === 0 ? r.stdout.trim() : `the door stopped: ${r.stderr.split('\n').join(' ').slice(-1200)}`;
  return said ? { ok: false, diff: said } : { ok: true };
};
export const simWorldScenarios: readonly SimWorldScenario[] = [{ id: 'A-REPAIR-OF-A-FINISHED-PR-ENDS', title: 'The repair of a pull request ends when GitHub says that it landed or was closed', run }];
