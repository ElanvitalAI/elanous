// A cell whose promise says «live» was held for good when its contract did not say which real run that is, and only a plain `set` could write it.
// The rows door writes it now: one conversation names the event and what must be seen, another checks both against the words of the promise (DIRECTOR 12-31).
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import type { SimWorldScenario } from '../types.js';

const script = String.raw`
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setElanousConfigDir } from './src/elanous-config-dir.ts';
import { liveProofState } from './src/kit/requirement-judge/live-proof.ts';
import { amendLive } from './src/release-loop/amend-live.ts';
import { addItem, checklistHistory, listChecklist } from './src/release-loop/checklist.ts';
import { simCli } from './src/ux-sim/in-process-cli.ts';
const root = process.argv[1], V = '9.9.9', failures = [];
setElanousConfigDir(root);
const want = (label, yes, seen) => { if (!yes) failures.push(label + ': expected true, observed ' + JSON.stringify(seen)); };
const proof = { kind: 'sim', ref: 'supervisors/GOAL-DOOR-PROOF', status: 'new' };
const cell = (id, doneCriterion, more = {}) => addItem(V, { id, title: 'The list of ' + id, doneCriterion, origin: { by: 'machine', via: 'sim' }, contract: { contract: 'goal-contract@1', core: [{ id: 'C1', claim: 'The list of ' + id + ' is sorted by name', security4: 'none', proof }],
  sim: { device: 'supervisors', status: 'exists' }, edges: [{ id: 'E1', case: 'An empty list of ' + id, expect: 'pinned', proof }], universe: [{ id: 'U1', universe: 'test', event: 'The page of ' + id + ' is opened', proof }], ...more } });
const at = id => listChecklist(V).items.find(i => i.id === id), state = id => liveProofState(at(id));
const live = [{ kind: 'server', event: 'Three names are added in the wrong order', seen: 'the list shows them in order' }];
const ask = (id, more = {}) => ({ version: V, id, expected: at(id).contract, live, writer: { brain: 'reader', conversation: 'one', why: 'It is what a person sees' }, checker: { brain: 'reader', conversation: 'two', why: 'It is the sorting', verdict: 'accept', promise: 'is sorted by name' }, ...more });
const refused = (label, words, input) => { const before = JSON.stringify(at(input.id).contract); let why = ''; try { amendLive(input, 'OP'); } catch (e) { why = e.message; } want(label, words.test(why) && JSON.stringify(at(input.id).contract) === before, why); };
cell('LIST-LIVE', 'The list works live'); cell('LIST-DEVICE', '실기 3회 연속 GREEN'); cell('LIST-PLAIN', 'The list is sorted'); cell('LIST-SAID', 'The list works live', { live_proof: [{ kind: 'hq-live', what: 'one run' }] });
want('at first nobody knows which run', state('LIST-LIVE').wait === 'live-unknown', state('LIST-LIVE'));
const { checker, writer } = ask('LIST-LIVE');
refused('one conversation is not two', /one conversation/, ask('LIST-LIVE', { checker: { ...checker, conversation: 'one' } }));
refused('the checker can say no', /checker refused/, ask('LIST-LIVE', { checker: { ...checker, verdict: 'refuse' } }));
refused('a reader without a reason', /no name, conversation or reason/, ask('LIST-LIVE', { writer: { ...writer, why: '' } }));
refused('words that the promise does not hold', /words of the promise/, ask('LIST-LIVE', { checker: { ...checker, promise: 'is sorted by its age' } }));
refused('a run where nothing is seen', /what must be seen/, ask('LIST-LIVE', { live: [{ ...live[0], seen: ' ' }] }));
refused('no run at all', /what must be seen/, ask('LIST-LIVE', { live: [] }));
refused('«none» is not written here', /what must be seen/, ask('LIST-LIVE', { live: 'none' }));
refused('a place nobody knows', /does not answer/, ask('LIST-LIVE', { live: [{ ...live[0], kind: 'moon' }] }));
refused('a server is no real device', /does not answer/, ask('LIST-DEVICE'));
refused('a cell that asks for no real run', /nothing in it asks/, ask('LIST-PLAIN'));
refused('what was asked stays', /already says/, ask('LIST-SAID'));
refused('a contract that moved is read again', /changed after it was read/, ask('LIST-LIVE', { expected: at('LIST-PLAIN').contract }));
const old = at('LIST-LIVE'), file = join(root, 'ask.json'); writeFileSync(file, JSON.stringify(ask('LIST-LIVE')));
const door = async (...args) => { const r = await simCli(['release', 'checklist', 'rows', 'LIST-LIVE', '--version', V, ...args], { mode: 'spawn', stateRoot: root, timeoutMs: 60_000, env: { ELANOUS_TRACK: 'OP' }, allowPaths: [['release', 'checklist', 'rows']] }); want('the command ends well', r.exitCode === 0, (r.stderr + r.stdout).slice(-600)); return r.stdout; };
const said = await door('--file', file), now = at('LIST-LIVE'), { live_proof, ...rest } = now.contract;
want('the run stands in the contract, and nothing else changed', JSON.stringify(live_proof) === JSON.stringify([{ kind: 'server', what: 'Three names are added in the wrong order → the list shows them in order' }]) && JSON.stringify(rest) === JSON.stringify(old.contract) && now.doneCriterion === old.doneCriterion && now.status === old.status, now);
want('the command shows it', said.includes('real run: server: Three names'), said);
want('the cell waits for that run, it is not done', state('LIST-LIVE').wait === 'live-proof', state('LIST-LIVE'));
const reason = checklistHistory('LIST-LIVE').filter(h => h.field === 'contract').at(-1)?.reason ?? '';
want('the record has both readers and the words of the promise', ['reader (one)', 'reader (two)', '«is sorted by name»', 'It is the sorting'].every(w => reason.includes(w)), reason);
await door('--undo'); want('undo takes it out again', JSON.stringify(at('LIST-LIVE').contract) === JSON.stringify(old.contract), at('LIST-LIVE').contract);
console.log(failures.join('\u2028'));
`;

const run: SimWorldScenario['run'] = async ctx => {
  const door = spawnSync(process.execPath, ['-e', script, ctx.universeRoot], { cwd: resolve(import.meta.dir, '../../../..'), encoding: 'utf8', timeout: 90_000, env: { ...process.env, ELANOUS_STATE_DIR: ctx.universeRoot, ELANOUS_STATE_DIR_SOURCE: 'explicit' } });
  const said = door.status === 0 ? door.stdout.trim() : `the rows door stopped: ${door.stderr.replace(/\s+/gu, ' ').slice(-1500)}`;
  return said ? { ok: false, diff: said } : { ok: true };
};

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: 'A-LIVE-CELL-SAYS-WHAT-IS-SEEN', title: 'Which real run a cell asks for is written once and checked against the promise by another conversation', run },
];
