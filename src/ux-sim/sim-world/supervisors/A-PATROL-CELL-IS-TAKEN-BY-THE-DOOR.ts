// Two real makers meet the board door; only the readings and the board are synthetic.
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import type { SimWorldScenario } from '../types.js';

const script = String.raw`
import { existsSync } from 'node:fs';
import { setElanousConfigDir } from './src/elanous-config-dir.ts';
import { addItem, listChecklist } from './src/release-loop/checklist.ts';
import { loadSweepPolicy } from './src/ux-sim/elan-sim/sweep/policy.ts';
import { planCells, toRows } from './src/ux-sim/elan-sim/sweep/findings.ts';
import { createBody } from './src/loop-agent/bodies/autopsy.ts';
import { readGraphBody } from './src/loop-agent/v3/graph-body.ts';
import { fileAgentMemory } from './src/loop-agent/memory.ts';
import { tickAgent } from './src/loop-agent/runtime.ts';
const root = process.argv[1], V = '9.9.9', failures = [], now = new Date('2026-12-31T00:00:00Z');
setElanousConfigDir(root);
const want = (label, yes, seen) => { if (!yes) failures.push(label + ': ' + JSON.stringify(seen)); };
const finding = { elan:'land-steward', shape:'zombie', subject:'steward', evidence:'No work in three ticks', severity:'high', source:'live' };
const first = toRows([finding], [], '2026-12-30T00:00:00Z');
const second = toRows([finding], first, '2026-12-31T00:00:00Z');
const policy = loadSweepPolicy(), plans = planCells(second, policy, () => 'OP', 0, { has: () => false });
want('one repeated finding makes one cell', plans.length === 1, plans);
want('a fresh finding is not opened', planCells(first, policy, () => 'OP', 0, { has: () => false }).length === 0, first);
want('a cell already on the board is not opened again', planCells(second, policy, () => 'OP', 0, { has: () => true }).length === 0, second);
const directive = { ...finding, shape:'directive-breach', source:'directive', subject:'rule-one' };
const d1 = toRows([directive], [], '2026-12-30T00:00:00Z');
const d2 = toRows([directive], d1, '2026-12-31T00:00:00Z', '2026-12-30T00:00:00Z');
const ds = planCells(d2, policy, () => 'OTHER', 0, { has: () => false });
want('directive owner and policy reference are preserved', ds.length === 1 && ds[0].owner === 'land-steward' && ds[0].input.refs.includes('graphs/policies/directive-conformance.yaml') && ds[0].input.refs.every(ref => existsSync(ref)), ds);
if (plans[0]) {
  const cell = plans[0].input;
  want('every named document exists', (cell.refs ?? []).every(ref => existsSync(ref.split('#')[0])), cell.refs);
  try { addItem(V, cell); } catch (e) { failures.push('patrol board door: ' + e.message); }
  want('the patrol cell is on the board', listChecklist(V).items.some(x => x.id === cell.id), cell.id);
}
const rows = [], cells = [], posts = [];
const deps = { deaths: () => ({ deaths: [], unknown: [] }), rows: () => rows, record: x => rows.push(...x), cells: () => cells,
  recordCell: x => cells.push(x), openCell: (id, title, body, source, proof, contract, done) => {
    try { addItem(V, { id, title, body, source, owner: 'OP', dispatchKind: 'code', priority: 'P2', doneProof: proof, contract, doneCriterion: done }); return {ok:true,line:'added'}; }
    catch(e) { return {ok:false,line:String(e.message)}; }
  } };
const card = readGraphBody('autopsy-agent').card, memory = fileAgentMemory(root, card.id, card.supervisor);
const ports = { memory, post(key,to,body) { posts.push({key,to,body}); return posts.length; }, beat() {}, speak() {}, llm: null };
const body = createBody({ stateRoot: root, card }, deps);
for (let i=0;i<3;i++) rows.push({ id:'land:'+i, at:now.toISOString(), kind:'land-refused', ref:'pr:'+i, cls:'land:stale-head', basis:'structured' });
const tick = await tickAgent(card, body, ports, now);
const cell = listChecklist(V).items.find(x => x.id === 'AUTOPSY-LAND-STALE-HEAD');
want('autopsy cell goes through the board door', !!cell, tick);
want('the promise names cause and cases', !!cell && cell.contract?.core.length === 1 && ['land:stale-head','pr:0','pr:1','pr:2'].every(x => cell.contract.core[0].claim.includes(x)), cell?.contract);
want('edge event proof and done criterion are present', !!cell?.contract?.edges.length && !!cell.contract.universe?.length && !!cell.doneCriterion?.includes('land:stale-head'), cell);
for (let i=0;i<3;i++) rows.push({ id:'hand:'+i, at:now.toISOString(), kind:'hand-raise', ref:'cell:CASE-'+i, cls:'hand:data-access', basis:'structured' });
const handTick = await tickAgent(card, body, ports, new Date(+now + 11*60000));
want('missing data pointers open an upstream repair cell', listChecklist(V).items.some(x => x.id === 'AUTOPSY-HAND-DATA-ACCESS'), { posts, handTick });
// source: #65776 — three repeated causes and the next tick after the earlier 11-minute step.
for (let i=0;i<3;i++) rows.push({ id:'secret:'+i, at:now.toISOString(), kind:'land-refused', ref:'pr:SECRET-'+i, cls:'land:password', basis:'structured' });
const sensitiveTick = await tickAgent(card, body, ports, new Date(+now + 22*60000));
want('sensitive causes go to a person, not a cell', posts.some(p => p.to === 'OP' && p.body.includes('land:password') && p.body.includes('pr:SECRET-0')) && !listChecklist(V).items.some(x => x.id === 'AUTOPSY-LAND-PASSWORD'), { posts, sensitiveTick });
console.log(failures.join('\u2028'));
`;
const run: SimWorldScenario['run'] = async ctx => {
  const r = spawnSync(process.execPath, ['-e', script, ctx.universeRoot], { cwd: resolve(import.meta.dir, '../../../..'), encoding: 'utf8', timeout: 90_000, env: { ...process.env, ELANOUS_STATE_DIR: ctx.universeRoot, ELANOUS_STATE_DIR_SOURCE: 'explicit' } });
  const said = r.status === 0 ? r.stdout.trim() : `The scene stopped: ${r.stderr.slice(-3000)}`;
  return said ? { ok: false, diff: said } : { ok: true };
};
export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: 'A-PATROL-CELL-IS-TAKEN-BY-THE-DOOR', title: 'Two makers and the board door', run },
  { id: 'GOAL-LAND-REPAIR-65776-PROOF', title: 'Missing pointers and sensitive causes take the right doors', run },
];
