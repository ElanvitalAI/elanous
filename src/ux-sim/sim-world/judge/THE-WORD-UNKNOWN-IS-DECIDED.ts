// A contract that nobody looked at carries the word «unknown», and that word counts as guarded. It could be changed nowhere with a record.
// The rows door decides it by the changed lines of the landed work, when two conversations read them and name the same word (DIRECTOR 12-30).
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import type { SimWorldScenario } from '../types.js';

const script = String.raw`
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setElanousConfigDir } from './src/elanous-config-dir.ts';
import { undoRows } from './src/release-loop/amend-rows.ts';
import { amendWord, changedLinesIn, raiseWord } from './src/release-loop/amend-word.ts';
import { addItem, checklistHistory, listChecklist, setItem } from './src/release-loop/checklist.ts';
const root = process.argv[1], repo = join(root, 'repo'), V = '9.9.9', failures = [];
setElanousConfigDir(root);
const want = (label, yes, seen) => { if (!yes) failures.push(label + ': expected true, observed ' + JSON.stringify(seen)); };
const git = (...a) => execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...a], { encoding: 'utf8' });
mkdirSync(join(repo, 'src'), { recursive: true }); git('init', '-q', '-b', 'main');
const land = (pr, file, text) => { writeFileSync(join(repo, file), text); git('add', '-A'); git('commit', '-q', '-m', 'work (#' + pr + ')'); };
land(1001, 'src/list.ts', 'const order = 1;\n'); land(1002, 'src/list.ts', 'const order = 2;\n'); land(1003, 'src/wipe.ts', 'rmSync(folder);\n'); land(1004, 'src/list.test.ts', 'test me\n');
const changed = changedLinesIn(repo, 'main');
const proof = { kind: 'sim', ref: 'supervisors/GOAL-DOOR-PROOF', status: 'new' };
const cell = (id, evidence, security4 = 'unknown') => { addItem(V, { id, title: 'The list of ' + id, doneCriterion: 'The list of ' + id + ' is sorted', origin: { by: 'machine', via: 'sim' }, contract: { contract: 'goal-contract@1', core: [{ id: 'C1', claim: 'The list of ' + id + ' is sorted', security4, proof }],
  sim: { device: 'supervisors', status: 'exists' }, edges: [{ id: 'E1', case: 'An empty list of ' + id, expect: 'pinned', proof }], universe: [{ id: 'U1', universe: 'test', event: 'The page of ' + id + ' is opened', proof }] } }); setItem(V, id, { status: 'yellow', evidence }, 'OP'); };
const at = id => listChecklist(V).items.find(i => i.id === id), word = id => at(id).contract.core[0].security4;
const reader = (conversation, word, pr, line) => ({ brain: 'reader', conversation, word, lines: [{ pr, line }], why: 'It only sorts' });
const ask = (id, pr, line, w = 'none', more = {}) => ({ version: V, id, expected: at(id).contract, row: 'C1', read: [pr], writer: reader('one', w, pr, line), checker: reader('two', w, pr, line), ...more });
const refused = (label, words, input) => { const before = JSON.stringify(at(input.id).contract); let why = ''; try { amendWord(input, 'OP', changed); } catch (e) { why = e.message; } want(label, words.test(why) && JSON.stringify(at(input.id).contract) === before, why || 'written'); };
cell('LIST-ONE', '#1002'); cell('LIST-WIPE', '#1003'); cell('LIST-TESTS', '#1004'); cell('LIST-GIVEN', '#1002', 'data-loss'); cell('LIST-TWO', '#1002 #1003'); cell('LIST-NOWHERE', '#1077');
const line = 'const order = 2;';
refused('two readers that differ decide nothing', /different words/, { ...ask('LIST-ONE', 1002, line), checker: reader('two', 'data-loss', 1002, line) });
refused('one conversation is not two', /one conversation/, { ...ask('LIST-ONE', 1002, line), checker: reader('one', 'none', 1002, line) });
refused('a guessed line does not count', /did not change this line/, ask('LIST-ONE', 1002, 'const order = 9;'));
refused('a word without a line does not count', /names no changed line/, { ...ask('LIST-ONE', 1002, line), checker: { ...reader('two', 'none', 1002, line), lines: [] } });
refused('a second «unknown» decides nothing', /decides nothing/, ask('LIST-ONE', 1002, line, 'unknown'));
refused('a word that was given stays', /is not «unknown»/, ask('LIST-GIVEN', 1002, line));
refused('every landing is read', /#1003 was not read/, ask('LIST-TWO', 1002, line));
refused('tests alone say nothing', /changed a product line/, ask('LIST-TESTS', 1004, 'test me'));
refused('work that never landed says nothing', /changed a product line/, ask('LIST-NOWHERE', 1077, line));
const old = at('LIST-ONE');
refused('a contract that moved is read again', /changed after it was read/, { ...ask('LIST-ONE', 1002, line), expected: at('LIST-TWO').contract });
const decisions = join(process.env.HOME, 'elanous-hq/seats/OP'); mkdirSync(decisions, { recursive: true }); let decided = '';
const director = (name, by = 'DIRECTOR') => { decided += ['2026-12-31T00:0' + decided.split('\n').length + ':00Z', name, 'read and refused', by, by].join('\t') + '\n'; writeFileSync(join(decisions, 'DECISIONS-OP.tsv'), decided); };
director('SCENE-PROOF-LIST-ONE-NO'); refused('a cell that DIRECTOR refused by name keeps its word', /refused this cell by name/, ask('LIST-ONE', 1002, line));
director('SCENE-PROOF-LIST-ONE-NO-LIFTED', 'OP'); refused('only he takes it back', /refused this cell by name/, ask('LIST-ONE', 1002, line));
director('SCENE-PROOF-LIST-WIPE-NO'); director('SCENE-PROOF-LIST-WIPE-NO-LIFTED'); director('SCENE-PROOF-LIST-ONE-NO-LIFTED');
amendWord(ask('LIST-ONE', 1002, line), 'OP', changed);
const now = at('LIST-ONE');
want('only the word changed', word('LIST-ONE') === 'none' && JSON.stringify({ ...now.contract, core: old.contract.core }) === JSON.stringify(old.contract) && now.contract.core[0].claim === old.contract.core[0].claim && now.status === 'yellow' && now.evidence === old.evidence, now);
const reason = checklistHistory('LIST-ONE').filter(h => h.field === 'contract').at(-1)?.reason ?? '';
want('the record has the readers, the reason and the line', ['unknown → none', 'reader (one)', 'reader (two)', 'It only sorts', '#1002 «' + line + '»'].every(w => reason.includes(w)), reason);
undoRows(V, 'LIST-ONE', 'OP'); want('undo brings the word back', word('LIST-ONE') === 'unknown', word('LIST-ONE'));
amendWord(ask('LIST-WIPE', 1003, 'rmSync(folder);', 'data-loss'), 'OP', changed); want('the true subject goes in as well', word('LIST-WIPE') === 'data-loss', word('LIST-WIPE'));
cell('LIST-LOW', '#1002', 'none');
const raise = (id, raise, why = 'It opens a program of another person') => ({ version: V, id, expected: at(id).contract, raise, why });
const notRaised = (label, words, input) => { const before = word(input.id); let why = ''; try { raiseWord(input, 'OP'); } catch (e) { why = e.message; } want(label, words.test(why) && word(input.id) === before, why); };
notRaised('raising to «none» is no raising', /no guarded word/, raise('LIST-WIPE', 'none'));
notRaised('a guarded word is not made weaker', /as strict as/, raise('LIST-WIPE', 'authz'));
notRaised('a raise has a reason', /no reason/, raise('LIST-LOW', 'authz', ' '));
raiseWord(raise('LIST-LOW', 'exec-approval'), 'OP'); want('one person makes it stricter', word('LIST-LOW') === 'exec-approval', word('LIST-LOW'));
let back = ''; try { undoRows(V, 'LIST-LOW', 'OP'); } catch (e) { back = e.message; } want('the undo of rows does not lower it', /not a rewrite/.test(back) && word('LIST-LOW') === 'exec-approval', back);
console.log(failures.join('\u2028'));
`;

const run: SimWorldScenario['run'] = async ctx => {
  const door = spawnSync(process.execPath, ['-e', script, ctx.universeRoot], { cwd: resolve(import.meta.dir, '../../../..'), encoding: 'utf8', timeout: 60_000, env: { ...process.env, HOME: ctx.universeRoot, ELANOUS_STATE_DIR: ctx.universeRoot, ELANOUS_STATE_DIR_SOURCE: 'explicit' } });
  const said = door.status === 0 ? door.stdout.trim() : `the rows door stopped: ${door.stderr.replace(/\s+/gu, ' ').slice(-1500)}`;
  return said ? { ok: false, diff: said } : { ok: true };
};

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: 'THE-WORD-UNKNOWN-IS-DECIDED', title: 'The word «unknown» is decided by the changed lines, read twice', run },
];
