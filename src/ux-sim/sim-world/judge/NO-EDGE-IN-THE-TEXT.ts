// Many ordinary cells carry the same stock sentence as their edge, and the words said before their work name no boundary at all. An edge
// could then only be invented. The rows door takes such a row away when the checker of the other company looked for a boundary and found none.
// Money, secrets, permissions, deletion and customers still owe an edge, and an edge that only this cell has stays.
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import type { SimWorldScenario } from '../types.js';

const script = String.raw`
import { setElanousConfigDir } from './src/elanous-config-dir.ts';
import { contractRowsState } from './src/kit/goal-contract/copied-rows.ts';
import { amendRows, undoRows } from './src/release-loop/amend-rows.ts';
import { addItem, listChecklist } from './src/release-loop/checklist.ts';
const root = process.argv[1], V = '9.9.9', REASON = 'The text before the work names no boundary', STOCK = 'An input that does not meet the done criterion', failures = [];
setElanousConfigDir(root);
const want = (label, yes, seen) => { if (!yes) failures.push(label + ': expected true, observed ' + JSON.stringify(seen)); };
const proof = { kind: 'sim', ref: 'supervisors/GOAL-DOOR-PROOF', status: 'new' };
const cell = (id, claim, edge = STOCK, security4 = 'none', event = 'The page of ' + id + ' is opened') => ({ id, title: 'The list of ' + id, doneCriterion: claim, origin: { by: 'machine', via: 'sim' }, contract: { contract: 'goal-contract@1', core: [{ id: 'C1', claim, security4, proof }],
  sim: { device: 'supervisors', status: 'exists' }, edges: [{ id: 'E1', case: edge, expect: 'pinned', proof }], universe: [{ id: 'U1', universe: 'test', event, proof }] } });
const at = id => listChecklist(V).items.find(i => i.id === id).contract, said = run => { try { run(); return ''; } catch (e) { return e.message; } };
const ask = (id, more) => ({ version: V, id, expected: at(id), event: 'The page of ' + id + ' is opened by its own door', noEdge: REASON, boundary: 'none', leaving: 'none: stock text', author: 'openai', checker: 'google', verdict: 'accept', why: 'read', ...more });
for (const c of [cell('LIST-ONE', 'The list shows its newest entry first'), cell('LIST-TWO', 'The list is read once'), cell('LIST-OWN', 'The list has a title', 'An empty list says that it is empty'),
  cell('LIST-MONEY', 'The payment list shows its newest entry first'), cell('LIST-SECRET', 'The secret names are sorted'), cell('LIST-GUARD', 'The gate list is sorted', STOCK, 'authz'), cell('LIST-EVENT', 'The names are sorted', STOCK, 'none', 'A password is typed into the list')]) addItem(V, c);
for (const c of [cell('LIST-DELETION', 'The deletion list is sorted'), cell('LIST-CUSTOMER', 'The customer list is sorted')]) addItem(V, c);
const kept = (id, words, more = {}) => { const why = said(() => amendRows(ask(id, more), 'OP')); want(id + ' keeps its edge because of ' + words, words.test(why) && at(id).edges.length === 1 && at(id).edges[0].case === (id === 'LIST-OWN' ? 'An empty list says that it is empty' : STOCK), [why, at(id).edges]); };
kept('LIST-ONE', /did not find that the text names no boundary/, { boundary: undefined });
kept('LIST-ONE', /an empty list/, { boundary: 'an empty list' });
kept('LIST-ONE', /same company/, { checker: 'openai' });
kept('LIST-OWN', /whose edge is a sentence of many cells/);
for (const id of ['LIST-MONEY', 'LIST-SECRET', 'LIST-GUARD', 'LIST-EVENT']) kept(id, /owes an edge/);
kept('LIST-DELETION', /owes an edge/, { event: 'A retired entry is removed from the list' });
kept('LIST-CUSTOMER', /owes an edge/, { event: 'A reader sorts the list by name' });
amendRows(ask('LIST-ONE', {}), 'OP');
const now = at('LIST-ONE');
want('the ordinary cell has no edge and says why', now.edges.length === 0 && now.fault_without_edge === REASON && now.core[0].claim === 'The list shows its newest entry first', now);
want('its rows count as its own', contractRowsState({ id: 'LIST-ONE', contract: now }, listChecklist(V).items).state === 'own', contractRowsState({ id: 'LIST-ONE', contract: now }, listChecklist(V).items));
undoRows(V, 'LIST-ONE', 'OP');
want('undo puts the edge back', at('LIST-ONE').edges[0]?.case === STOCK && at('LIST-ONE').fault_without_edge === undefined, at('LIST-ONE'));
console.log(failures.join('\u2028'));
`;

const run: SimWorldScenario['run'] = async ctx => {
  const door = spawnSync(process.execPath, ['-e', script, ctx.universeRoot], { cwd: resolve(import.meta.dir, '../../../..'), encoding: 'utf8', timeout: 60_000, env: { ...process.env, ELANOUS_STATE_DIR: ctx.universeRoot, ELANOUS_STATE_DIR_SOURCE: 'explicit' } });
  const said = door.status === 0 ? door.stdout.trim() : `the rows door stopped: ${door.stderr.slice(-1500)}`;
  return said ? { ok: false, diff: said } : { ok: true };
};

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: 'NO-EDGE-IN-THE-TEXT', title: 'An ordinary cell with a stock edge may say that its text names no boundary', run },
];
