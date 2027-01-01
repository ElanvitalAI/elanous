// A failing test on main becomes a repair cell. The cell promises that this very failure does not come back, and it ends as done, never green,
// when the test passes again on two servers without a repair. The records, the board and the repository are made here; the makers and the door are the product's.
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import type { SimWorldScenario } from '../types.js';

const script = String.raw`
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setElanousConfigDir } from './src/elanous-config-dir.ts';
import { submitFailure, sweepFailures } from './src/kit/failure-inbox/index.ts';
import { contractRowsState } from './src/kit/goal-contract/copied-rows.ts';
import { parseGoalContract } from './src/kit/goal-contract/index.ts';
import { closeGoneFaults, readTestReadings } from './src/release-loop/fault-gone.ts';
import { addItem, listChecklist, setItem } from './src/release-loop/checklist.ts';
const root = process.argv[1], failures = [], V = '9.9.9', now = new Date('2026-12-25T00:00:00Z');
setElanousConfigDir(root);
const want = (label, yes, seen) => { if (!yes) failures.push(label + ': expected true, observed ' + JSON.stringify(seen)); };
const said = run => { try { run(); return ''; } catch (e) { return String(e.message); } };

// 1. what the maker of repair cells writes down
const made = [], inbox = join(root, 'inbox'), test = n => 'src/a' + n + '.test.ts > adds > works ' + n;
for (const n of [1, 2]) await submitFailure(test(n), { kind: 'test', ref: test(n), by: 'SIM' }, inbox, +now);
await sweepFailures(inbox, +now, { brain: async () => 'P0 surgery STRUCTURAL', register: (_v, cell) => { made.push(cell); } });
want('each failing test has one cell', made.length === 2, made.map(c => c.id));
for (const cell of made) {
  const c = cell.contract, line = cell.body.split('\n')[0];
  want('the promise is the recorded failure', c.core[0].claim.includes(line) && !/Reproduce first|without opening a PR/.test(c.core[0].claim), c.core[0].claim);
  want('the recorded failure is promised not to come back', c.core[0].claim === 'This recorded failure does not come back: ' + line, c.core[0].claim);
  want('the event is this failure and no edge is made up', c.universe[0].event.includes(line) && c.edges.length === 0 && !!c.fault_without_edge, c);
  want('the contract is whole and its rows are its own', !parseGoalContract(c).incomplete && !('error' in parseGoalContract(c)) && contractRowsState(cell, made).state === 'own', parseGoalContract(c));
  want('how to work on it stays in the goal', /Reproduce first/.test(cell.doneCriterion), cell.doneCriterion);
}

// 2. how such a cell ends when the test passes again
const repo = join(root, 'repo'); mkdirSync(repo, { recursive: true });
const hour = 3_600_000, dated = h => { process.env.GIT_COMMITTER_DATE = new Date(Date.now() + h * hour).toISOString(); };
const git = (...a) => execFileSync('git', ['-C', repo, '-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid', ...a], { encoding: 'utf8' }).trim();
git('init', '-q', '-b', 'main'); dated(-1); git('commit', '-q', '--allow-empty', '-m', 'the main of the evening before'); const before = git('rev-parse', 'HEAD');
dated(1); git('commit', '-q', '--allow-empty', '-m', 'main'); const main = git('rev-parse', 'HEAD'); git('update-ref', 'refs/remotes/origin/main', main);
git('commit', '-q', '--allow-empty', '-m', 'not landed'); const side = git('rev-parse', 'HEAD');
const id = k => 'FU-MAIN-0123456789ABCDEF000' + k, T = k => 'src/case' + k + '.test.ts > suite > case ' + k;
const NAMES = ['GONE', 'ONE-SERVER', 'STILL-RED', 'TEST-LOST', 'HAS-A-PR', 'FLEET-PR', 'SIDE-MAIN', 'NOT-READ', 'OLD-GREEN'];
for (const k of NAMES.keys()) addItem(V, { id: id(k), title: NAMES[k], doneCriterion: 'it passes', body: T(k) + '\nOriginal record: eln fail show X', contract: { ...made[0].contract, red_test: T(k) } });
addItem(V, { id: 'ORDINARY', title: 'ordinary', doneCriterion: 'it works', body: T(0), contract: { ...made[0].contract, fault_without_edge: undefined, edges: [{ id: 'E1', case: 'An edge', expect: 'pinned', proof: made[0].contract.core[0].proof }] } });
setItem(V, id(4), { evidence: 'repaired by #777' }, 'OP');
const line = (k, host, how, at = main) => JSON.stringify({ file: 'src/case' + k + '.test.ts', main: at, host, cases: { [T(k)]: how } });
const lines = [line(0, 'a', 'pass'), line(0, 'b', 'pass'), line(1, 'a', 'pass'), line(1, 'a', 'pass'), line(2, 'a', 'pass'), line(2, 'b', 'fail'), line(3, 'a', null), line(3, 'b', null),
  line(4, 'a', 'pass'), line(4, 'b', 'pass'), line(5, 'a', 'pass'), line(5, 'b', 'pass'), line(6, 'a', 'pass'), line(6, 'b', 'pass', side),
  line(8, 'a', 'pass', before), line(8, 'b', 'pass', before)];
const o = { repo, dryRun: false, now: () => now, repairOf: cell => cell === id(5) ? 88 : undefined }, at = k => listChecklist(V).items.find(i => i.id === id(k));
const dry = closeGoneFaults(V, readTestReadings(lines.join('\n')), { ...o, dryRun: true });
want('a dry run writes nothing', dry.filter(r => r.closed).length === 1 && at(0).status === 'yellow', dry);
const did = closeGoneFaults(V, readTestReadings(lines.join('\n')), o), why = k => did.find(r => r.cell === id(k))?.why ?? 'nothing said';
want('the test that passes on two servers ends its cell as done', at(0).status === 'done', at(0));
want('its record names main, both servers, the test and the way back', [main.slice(0, 12), 'on a', 'on b', T(0), 'not a green cell', '--status yellow'].every(w => at(0).evidence?.includes(w)), at(0).evidence);
for (const [k, word] of [[1, /2 servers are needed, 1/], [2, /did not pass on b: fail/], [3, /no commit was found that took it away/], [4, /#777/], [5, /#88/], [6, /not on main/], [8, /older than this cell/]])
  want(NAMES[k] + ' stays open and says why', at(k).status === 'yellow' && word.test(why(k)), [at(k).status, why(k)]);
want('a cell nobody read is not touched', at(7).status === 'yellow' && !did.some(r => r.cell === id(7)), did);
closeGoneFaults(V, readTestReadings([line(8, 'a', 'pass'), line(8, 'b', 'pass')].join('\n')), o);
want('a cell that an older green left open ends with a green of a later main', at(8).status === 'done', at(8));
want('an ordinary cell that quotes the same test is not touched', listChecklist(V).items.find(i => i.id === 'ORDINARY').status === 'yellow' && !did.some(r => r.cell === 'ORDINARY'), did);
want('no other write can call such a cell done or green', ['done', 'green'].every(status => /judge/.test(said(() => setItem(V, id(1), { status }, 'OP')))) && at(1).status === 'yellow', at(1).status);
want('the way back works', (setItem(V, id(0), { status: 'yellow', reason: 'the failure is there' }, 'OP'), at(0).status === 'yellow'), at(0).status);
want('a reading without a full main is refused', /no reading/.test(said(() => readTestReadings(JSON.stringify({ file: 'a.test.ts', main: 'abc', host: 'a', cases: {} })))), 'taken');
console.log(failures.join('\u2028'));
`;

const run: SimWorldScenario['run'] = async ctx => {
  const r = spawnSync(process.execPath, ['-e', script, ctx.universeRoot], { cwd: resolve(import.meta.dir, '../../../..'), encoding: 'utf8', timeout: 90_000, env: { ...process.env, ELANOUS_STATE_DIR: ctx.universeRoot, ELANOUS_STATE_DIR_SOURCE: 'explicit' } });
  const said = r.status === 0 ? r.stdout.trim() : `the door stopped: ${r.stderr.slice(-1500)}`;
  return said ? { ok: false, diff: said } : { ok: true };
};
export const simWorldScenarios: readonly SimWorldScenario[] = [{ id: 'FAULT-GONE-WITHOUT-A-REPAIR', title: 'A repair cell promises its recorded failure, and ends as done when the failure is gone by itself', run }];
