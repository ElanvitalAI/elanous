// A repair cell whose test a landing renamed ends with that landing as its proof: done, never green. Two conversations name the new test, git has to agree.
// The records, the board and the repository are made here; the maker of the cells and the door are the product's.
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import type { SimWorldScenario } from '../types.js';

const script = String.raw`
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setElanousConfigDir } from './src/elanous-config-dir.ts';
import { submitFailure, sweepFailures } from './src/kit/failure-inbox/index.ts';
import { addItem, listChecklist, setItem } from './src/release-loop/checklist.ts';
import { closeRenamedTests, readNewNames } from './src/release-loop/renamed-tests.ts';
const root = process.argv[1], failures = [], V = '9.9.9', now = new Date('2026-12-31T00:00:00Z');
setElanousConfigDir(root);
const want = (label, yes, seen) => { if (!yes) failures.push(label + ': observed ' + JSON.stringify(seen)); };
const F = 'src/lamp.test.ts', NAMES = ['burns old', 'flickers old', 'hums old', 'glows old', 'stays here', 'shines old', 'opens old', 'token old', 'dims old', 'warms old', 'unlisted old'], made = [], inbox = join(root, 'inbox');
await submitFailure(F + ' > lamp > first', { kind: 'test', ref: F + ' > lamp > first', by: 'SIM' }, inbox, +now);
await sweepFailures(inbox, +now, { brain: async () => 'P0 surgery STRUCTURAL', register: (_v, cell) => { made.push(cell); } });
const id = k => 'FU-MAIN-0123456789ABCDEF00' + String(k).padStart(2, '0'), T = k => F + ' > lamp > ' + NAMES[k];
for (const k of NAMES.keys()) addItem(V, { id: id(k), title: 'lamp ' + k, doneCriterion: 'it passes', body: T(k) + '\nOriginal record: eln fail show X', contract: { ...made[0].contract, red_test: T(k) } });
const repo = join(root, 'repo'); mkdirSync(join(repo, 'src'), { recursive: true });
const git = (...a) => execFileSync('git', ['-C', repo, '-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid', ...a], { encoding: 'utf8' }).trim();
const write = names => writeFileSync(join(repo, F), "describe('lamp', () => {\n" + names.map(n => "test('" + n + "', () => { lamp(); });").join('\n') + '\n});\n'), land = subject => { git('add', '.'); git('commit', '-q', '-m', subject); };
git('init', '-q', '-b', 'main'); write(NAMES); land('start');
const now1 = NAMES.map(n => n === 'glows old' || n === 'stays here' ? n : n.replace('old', 'new')); write(now1); land('The lamp tests say what the lamp does (#41)');
write(now1.map(n => n === 'glows old' ? 'glows new' : n).filter(n => n !== 'shines new')); land('Another change (#42)'); git('update-ref', 'refs/remotes/origin/main', git('rev-parse', 'HEAD'));
const said = (k, o = {}) => { const next = NAMES[k].replace('old', 'new'), r = who => ({ brain: 'reader', conversation: 'talk-' + who, word: 'renamed', successor: next, line: "+test('" + next + "', () => { lamp(); });", ...(o[who] ?? {}) }); return JSON.stringify({ cell: id(k), pr: o.pr ?? 41, readers: [r('a'), r('b')] }); };
setItem(V, id(9), { evidence: 'repaired by #777' }, 'OP');
const rows = [said(0), said(1, { b: { word: 'none' } }), said(2, { b: { successor: 'burns new' } }), said(3), said(4, { a: { successor: 'burns new' }, b: { successor: 'burns new' } }), said(5), said(6, { b: { conversation: 'talk-a' } }), said(7), said(8, { b: { line: 'the lamp is fine' } }), said(9), said(10)];
const names = readNewNames(rows.join('\n')), o = { repo, now: () => now, dryRun: false }, at = k => listChecklist(V).items.find(i => i.id === id(k));
const dry = closeRenamedTests(V, names, { ...o, dryRun: true }); want('a dry run writes nothing', dry.filter(r => r.closed).length === 1 && at(0).status === 'yellow', dry);
const did = closeRenamedTests(V, names, o), why = k => did.find(r => r.cell === id(k))?.why ?? 'nothing said';
want('a renamed test ends its cell as done', at(0).status === 'done', [at(0).status, why(0)]);
want('its record names the landing, the new test, both readers and the way back', ['#41', 'burns new', 'talk-a', 'talk-b', 'not a green cell', '--status yellow'].every(w => at(0).evidence?.includes(w)), at(0).evidence);
for (const [k, word] of [[1, /do not agree/], [2, /two different tests/], [3, /did not take this name away/], [4, /stands in its file on main/], [5, /new test does not stand/], [6, /two conversations/], [7, /a person reads it/], [8, /quotes no line/], [9, /has a landing/], [10, /a person reads it/]])
  want(NAMES[k] + ' stays open and says why', at(k).status === 'yellow' && word.test(why(k)), [at(k).status, why(k)]);
want('the landing that did it ends the one that named the wrong landing', closeRenamedTests(V, readNewNames(said(3, { pr: 42 })), o)[0].closed && at(3).status === 'done', at(3).status);
console.log(failures.join('\u2028'));
`;

const run: SimWorldScenario['run'] = async ctx => {
  const r = spawnSync(process.execPath, ['-e', script, ctx.universeRoot], { cwd: resolve(import.meta.dir, '../../../..'), encoding: 'utf8', timeout: 90_000, env: { ...process.env, ELANOUS_STATE_DIR: ctx.universeRoot, ELANOUS_STATE_DIR_SOURCE: 'explicit' } });
  const said = r.status === 0 ? r.stdout.trim() : `the door stopped: ${r.stderr.slice(-1500)}`;
  return said ? { ok: false, diff: said } : { ok: true };
};
export const simWorldScenarios: readonly SimWorldScenario[] = [{ id: 'A-TEST-THAT-GOT-A-NEW-NAME', title: 'A repair cell whose test a landing renamed ends as done with that landing as its proof', run }];
