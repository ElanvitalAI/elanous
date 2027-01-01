import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import type { SimWorldScenario } from '../types.js';

const script = String.raw`
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { setElanousConfigDir } from './src/elanous-config-dir.ts';
import { addItem, listChecklist, setItem } from './src/release-loop/checklist.ts';
import { fileDeskStore } from './src/kit/gate-desk/index.ts';
import { loadJobKinds, offloadOutPaths } from './src/kit/gate-desk/live.ts';
import { tickGoneDesk } from './src/release-loop/gone-fault-desk.ts';
const root = process.argv[1], repo = join(root, 'repo'), version = '9.9.9';
mkdirSync(repo, { recursive: true }); setElanousConfigDir(root);
const git = (...args) => execFileSync('git', ['-C', repo, '-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid', ...args], { encoding: 'utf8' }).trim();
process.env.GIT_COMMITTER_DATE = new Date(Date.now() + 3_600_000).toISOString(); // this main is newer than the cells below
git('init', '-q', '-b', 'main');
const files = ['green.test.ts', 'red.test.ts', 'unread.test.ts', 'same.test.ts', 'slow-a.test.ts', 'slow-b.test.ts'];
for (const file of files) writeFileSync(join(repo, file), "test('case', () => {});\n");
git('add', '.'); git('commit', '-qm', 'tests');
const main = git('rev-parse', 'HEAD'); git('update-ref', 'refs/remotes/origin/main', main);
const contract = { contract: 'goal-contract@1', sim: { device: 'supervisors', status: 'exists' }, core: [{ id: 'C1', claim: 'test passes', security4: 'none', proof: { kind: 'sim', ref: 'supervisors/GONE-FAULTS-CLOSE-BY-THEMSELVES', status: 'exists' } }], edges: [], universe: [{ id: 'U1', event: 'failure', universe: 'test', proof: { kind: 'sim', ref: 'supervisors/GONE-FAULTS-CLOSE-BY-THEMSELVES', status: 'exists' } }], fault_without_edge: 'no edge' };
const ids = files.map((_, i) => 'FU-MAIN-0000000' + i);
for (let i = 0; i < 3; i++) addItem(version, { id: ids[i], title: 'Test failure ' + i, body: files[i] + ' > case', doneCriterion: 'it passes', contract });
const store = fileDeskStore(join(root, 'gate-desk')), day = 24 * 3_600_000, start = Date.parse('2026-12-28T00:00:00Z');
const round = (at = start, runsPerDay = 100, clock = () => 0) => tickGoneDesk({ version, repo, main, now: new Date(at), policy: { filesPerRound: 3, retryHours: 24, runsPerDay, writeSeconds: 200 }, clock, stateRoot: root, store, kinds: loadJobKinds() });
const check = (yes, message) => { if (!yes) throw new Error(message); };
const at = id => listChecklist(version).items.find(c => c.id === id), mine = () => store.open().filter(j => j.by === 'gone-faults');
const finish = (job, host, end) => {
  const file = job.params.file, path = offloadOutPaths(root, job.key).stdout; mkdirSync(dirname(path), { recursive: true });
  if (end !== 'cut') writeFileSync(path, '<testsuites tests="1"><testsuite name="' + file + '" file="' + file + '" tests="1"><testcase name="case" file="' + file + '">' + (end === 'fail' ? '<failure message="failed"/>' : '') + '</testcase></testsuite></testsuites>');
  store.write({ ...job, status: 'done', host, result: { rc: end === 'pass' ? 0 : 1 } });
};
// A landing check stands in the queue the whole time, as it does at headquarters.
const when = new Date(start).toISOString();
store.write({ schema: 1, key: 'land-wait', kind: 'pregate-light', by: 'train', params: {}, status: 'queued', attempt: 1, submittedAt: when, queuedAt: when, updatedAt: when });
let said = round();
check(said.submitted === 3 && said.waiting === 3, 'with a landing check in the queue the round asked for ' + said.submitted + ' of 3 files');
const kinds = loadJobKinds().kinds;
check(kinds.get('offload-run').priority > kinds.get('pregate-light').priority && kinds.get('offload-run').minShare === 0, 'the readings do not stand behind the landing checks');
check(round().submitted === 0 && mine().length === 3, 'more than its files are open');
for (const j of mine()) finish(j, 'server-a', 'pass');
check(round().submitted === 3, 'the second server was not asked');
for (const j of mine()) { check(j.params.avoid_hosts === 'server-a' && j.params.snapshot === main, 'second reading not on another server and the same main'); finish(j, 'server-b', { [files[0]]: 'pass', [files[1]]: 'fail', [files[2]]: 'cut' }[j.params.file]); }
said = round();
check(said.completed === 1 && said.waiting === 2, 'the round did not say one closed and two waiting');
check(at(ids[0]).status === 'done', 'a test that passes on two servers did not end its cell');
check(at(ids[1]).status === 'yellow' && at(ids[1]).evidence.includes('did not pass'), 'red cell did not retain reason');
check(at(ids[2]).status === 'yellow' && at(ids[2]).evidence.includes('1 answered'), 'a run that was cut short counted');
check(round().submitted === 0, 'round repeated reads before retry');
addItem(version, { id: ids[3], title: 'Same server', body: files[3] + ' > case', doneCriterion: 'it passes', contract });
check(round(start + 1000, 6).submitted === 0, 'the ceiling of a day was passed');
check(round(start + 1000).submitted === 1, 'a new cell was not asked for');
for (const j of mine()) finish(j, 'server-a', 'pass'); round(start + 2000);
for (const j of mine()) finish(j, 'server-a', 'pass'); round(start + 3000);
check(at(ids[3]).status === 'yellow' && at(ids[3]).evidence.includes('1 answered'), 'same server closed cell');
// 12-29: a write took 5 to 15 seconds, and three visits in a row were ended by the runner before they told anything. A visit ends by itself now.
const slow = ['FU-MAIN-0000000A', 'FU-MAIN-0000000B', 'FU-MAIN-0000000C'], late = start + 60_000;
for (const [i, file] of ['slow-a.test.ts', 'slow-b.test.ts', 'slow-b.test.ts'].entries()) addItem(version, { id: slow[i], title: 'Slow ' + i, body: file + ' > case', doneCriterion: 'it passes', contract });
round(late); for (const j of mine()) finish(j, 'server-a', 'pass'); round(late + 1000); for (const j of mine()) finish(j, 'server-b', j.params.file === 'slow-a.test.ts' ? 'pass' : 'fail');
let clock = 0; const jobs = store.list().length;
said = round(late + 2000, 100, () => { const t = clock; clock += 250_000; return t; }); // 250 s a look: the write that ends cells has its turn, the one with the reasons is too late
check(said.completed === 1 && said.left === 1 && at(slow[0]).status === 'done' && at(slow[1]).status === 'yellow' && !at(slow[1]).evidence, 'the visit did not stop to write in time: ' + JSON.stringify(said));
// One cell of the second file has its answer from a visit that was cut short: the other one is read from the same two runs, without new ones.
setItem(version, slow[1], { evidence: '[fault-gone-reading] ' + new Date(late + 3000).toISOString() + ' · cut short' }, 'gone-faults');
said = round(late + 4000);
check(said.completed === 0 && said.submitted === 0 && !said.left && (at(slow[2]).evidence ?? '').includes('did not pass') && store.list().length === jobs, 'the rest was not read from the runs that were there: ' + JSON.stringify(said));
`;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GONE-FAULTS-CLOSE-BY-THEMSELVES',
  title: 'Gone faults are read although landing checks always wait, behind them and within the ceiling of a day',
  async run(ctx) {
    const r = spawnSync(process.execPath, ['-e', script, ctx.universeRoot], { cwd: resolve(import.meta.dir, '../../../..'), encoding: 'utf8', timeout: 60_000 });
    ctx.recorder.event('gone-fault-round', { seed: ctx.seed, status: r.status });
    if (r.status !== 0) return { ok: false, reason: 'round failed', diff: `${r.stdout}\n${r.stderr}` };
    return { ok: true };
  },
}];
