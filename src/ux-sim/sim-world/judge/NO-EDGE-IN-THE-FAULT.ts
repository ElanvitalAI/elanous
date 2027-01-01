// A cell made from a recorded failure promises that this failure does not come again. When the record names no boundary, an edge row could
// only be invented or taken from the landed code, so the rows door takes the row away and writes down why. Every other cell still owes one.
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import type { SimWorldScenario } from '../types.js';
import { withSceneProofs } from './GREEN-BY-SCENE-PROOF.js';

const script = String.raw`
import { readFileSync, writeFileSync } from 'node:fs';
import { setElanousConfigDir } from './src/elanous-config-dir.ts';
import { prepareChecklistAmend } from './src/cli/release-checklist-amend.ts';
import { contractRowsState } from './src/kit/goal-contract/copied-rows.ts';
import { settledFromContract } from './src/kit/goal-contract/settled.ts';
import { parseGoalContract } from './src/kit/goal-contract/index.ts';
import { amendRows, undoRows } from './src/release-loop/amend-rows.ts';
import { addItem, listChecklist } from './src/release-loop/checklist.ts';
const root = process.argv[1], V = '9.9.9', REASON = 'The record of the fault names no boundary', failures = [];
setElanousConfigDir(root);
const want = (label, yes, seen) => { if (!yes) failures.push(label + ': expected true, observed ' + JSON.stringify(seen)); };
const proof = { kind: 'sim', ref: 'supervisors/GOAL-DOOR-PROOF', status: 'new' };
const cell = (id, extra = {}) => ({ id, title: id, doneCriterion: id + ' is repaired', origin: { by: 'hand', via: 'sim' }, contract: { contract: 'goal-contract@1', core: [{ id: 'C1', claim: id + ' does not come again', security4: 'none', proof }],
  sim: { device: 'supervisors', status: 'exists' }, edges: [{ id: 'E1', case: 'An old edge of ' + id, expect: 'pinned', proof }], universe: [{ id: 'U1', universe: 'test', event: id + ' comes', proof }], ...extra } });
const at = id => listChecklist(V).items.find(i => i.id === id)?.contract, said = run => { try { run(); return ''; } catch (e) { return e.message + ' ' + (e.hint ?? ''); } };
const FAULT = 'FU-RECOVERY-0123456789ABCDEF0123-7', ask = (id, more) => ({ version: V, id, expected: at(id), event: 'The recorded failure is put in again', leaving: 'none', author: 'openai', checker: 'google', verdict: 'accept', why: 'read', ...more });
for (const id of [FAULT, 'ORDINARY']) addItem(V, cell(id));
const old = at(FAULT);
want('neither an edge nor a reason is refused', /both needed/.test(said(() => amendRows(ask(FAULT, {}), 'OP'))), at(FAULT));
want('an edge and a reason together are refused', /both needed/.test(said(() => amendRows(ask(FAULT, { edge: 'An edge', noEdge: REASON }), 'OP'))), at(FAULT));
want('an ordinary cell keeps its edge', /only a cell made from a recorded failure/.test(said(() => amendRows(ask('ORDINARY', { noEdge: REASON }), 'OP'))) && at('ORDINARY').edges.length === 1, at('ORDINARY'));
amendRows(ask(FAULT, { noEdge: REASON }), 'OP');
const now = at(FAULT);
want('the fault cell has no edge and says why', now.edges.length === 0 && now.fault_without_edge === REASON && now.universe[0].event === 'The recorded failure is put in again', now);
want('its rows count as its own', contractRowsState({ id: FAULT, contract: now }, []).state === 'own' && !parseGoalContract(now).incomplete, contractRowsState({ id: FAULT, contract: now }, []));
const slots = contract => settledFromContract(contract, { passedProofs: new Set() }).missing;
want('the settled rule asks this cell for no edge and every other cell for one', !slots(now).includes('edges') && slots(now).includes('core') && slots(old).includes('edges'), [slots(now), slots(old)]);
const file = root + '/contract.json'; writeFileSync(file, JSON.stringify({ ...at('ORDINARY'), edges: [], fault_without_edge: REASON }));
want('a plain contract change cannot take the edge away', /cannot change/.test(said(() => prepareChecklistAmend(V, ['ORDINARY'], { contract: file, reason: 'shorter' }))), at('ORDINARY'));
writeFileSync(file, JSON.stringify({ ...now, fault_without_edge: undefined }));
want('a plain contract change cannot take the reason away', /reason for having no edge/.test(said(() => prepareChecklistAmend(V, [FAULT], { contract: file, reason: 'shorter' }))), now);
want('a new cell cannot come without an edge', /names its edge/.test(said(() => addItem(V, cell('FU-RECOVERY-FEDCBA98765432100123-8', { edges: [], fault_without_edge: REASON })))), listChecklist(V).items.map(i => i.id));
want('a reason beside an edge row is no contract', 'error' in parseGoalContract({ ...old, fault_without_edge: REASON }), parseGoalContract({ ...old, fault_without_edge: REASON }));
undoRows(V, FAULT, 'OP');
want('undo puts the edge back', at(FAULT).edges.length === 1 && at(FAULT).fault_without_edge === undefined, at(FAULT));
console.log(failures.join('\u2028'));
`;

const judged = withSceneProofs(async ({ green, rows, want }) => {
  const two = rows().filter(row => row.row !== 'E1');
  await green('fault-without-an-edge', { instead: { fault_without_edge: 'The record names no boundary' }, readers: [two, two] });
  // Since 12-30 an event that nobody saw is a line at the cell, no cell of its own; a promise that nobody saw still stops the cell (GREEN-BY-SCENE-PROOF).
  const unseen = await green('its-event-is-not-seen', { instead: { fault_without_edge: 'The record names no boundary' }, readers: [two.map(row => row.row === 'U1' ? { ...row, seen: false, hole: 'critical' as const, text: 'the event does not come' } : row), two] });
  want('the event that nobody saw stands at the cell', !unseen.added.length && unseen.holes.some(hole => hole.includes('the event does not come')), unseen);
});

const run: SimWorldScenario['run'] = async ctx => {
  const door = spawnSync(process.execPath, ['-e', script, ctx.universeRoot], { cwd: resolve(import.meta.dir, '../../../..'), encoding: 'utf8', timeout: 60_000, env: { ...process.env, ELANOUS_STATE_DIR: ctx.universeRoot, ELANOUS_STATE_DIR_SOURCE: 'explicit' } });
  const said = door.status === 0 ? door.stdout.trim() : `the rows door stopped: ${door.stderr.slice(-1500)}`;
  if (said) return { ok: false, diff: said };
  return judged(ctx);
};

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: 'NO-EDGE-IN-THE-FAULT', title: 'A cell made from a recorded failure owes no edge when the record names none, and says why', run },
];
