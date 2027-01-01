// A-TEST-THAT-IS-GONE-ENDS-ITS-CELL. S: a red test of main makes a cell. C (12-31): 336 open cells named a test that main no longer has, and nothing ended them.
// Real git, the real round of the gone-faults loop on a board of its own; only the texts of the pull requests are given.
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import type { SimWorldScenario } from '../types.js';

const script = String.raw`
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setElanousConfigDir } from './src/elanous-config-dir.ts';
import { addItem, listChecklist, setItem } from './src/release-loop/checklist.ts';
import { fileDeskStore } from './src/kit/gate-desk/index.ts';
import { loadJobKinds } from './src/kit/gate-desk/live.ts';
import { tickGoneDesk } from './src/release-loop/gone-fault-desk.ts';
const root = process.argv[1], repo = join(root, 'repo'), version = '9.9.9', failures = [];
const want = (what, ok, saw) => { if (!ok) failures.push(what + ': ' + JSON.stringify(saw)); };
mkdirSync(join(repo, 'src'), { recursive: true }); setElanousConfigDir(root);
const git = (...a) => execFileSync('git', ['-C', repo, '-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid', ...a], { encoding: 'utf8' }).trim();
const put = (name, ...titles) => writeFileSync(join(repo, 'src', name + '.test.ts'), "import { f } from './" + name + ".js';\n" + [1, 2, 3, 4, 5, 6].map(i => '// line ' + i + ' of the same reader of the disk\n').join('') + titles.map(t => "test('" + t + "', () => { expect(f()).toBe(1); });\n").join(''));
const land = subject => { git('add', '-A'); git('commit', '-qm', subject); return git('rev-parse', 'HEAD'); };
git('init', '-q', '-b', 'main');
const title = n => 'the ' + n + ' disk is full and says so';
const names = ['said', 'lost', 'whole', 'repair', 'named', 'renamed', 'moved', 'beside', 'built', 'secret', 'open', 'foreign', 'seen', 'table'];
for (const n of names) { put(n, title(n), 'another case'); writeFileSync(join(repo, 'src', n + '.ts'), 'export const f = () => 1;\n'); }
put('beside', 'another case'); writeFileSync(join(repo, 'src/beside.ts'), "export const f = () => 1;\nexport const cases = [{ name: '" + title('beside') + "' }];\n");
put('foreign', 'another case'); put('seen', 'another case'); put('table', 'the table row ' + '$' + '{n} has a clear name', 'another case'); // main never had these three titles; the third is built while the tests run
land('the tests');
const id = n => 'FU-MAIN-0123456789ABCDEF00' + String(10 + names.indexOf(n)), T = (n, t = title(n)) => 'src/' + n + '.test.ts > ' + t;
const contract = { contract: 'goal-contract@1', sim: { device: 'supervisors', status: 'exists' }, core: [{ id: 'C1', claim: 'test passes', security4: 'none', proof: { kind: 'sim', ref: 'supervisors/A-TEST-THAT-IS-GONE-ENDS-ITS-CELL', status: 'exists' } }],
  edges: [{ id: 'E1', case: 'it is red again', expect: 'pinned', proof: { kind: 'sim', ref: 'supervisors/A-TEST-THAT-IS-GONE-ENDS-ITS-CELL', status: 'exists' } }], universe: [{ id: 'U1', universe: 'test', event: 'main runs', proof: { kind: 'sim', ref: 'supervisors/A-TEST-THAT-IS-GONE-ENDS-ITS-CELL', status: 'exists' } }] };
const body = { built: T('built', 'case 7 of a table'), secret: T('secret', 'the password is asked once'),
  foreign: T('foreign') + '\nseen by mission:fc-202612280000-1 · at 2026-12-28T00:00:00.000Z', seen: T('seen') + '\nseen by pregate:7 · at 2026-12-28T00:00:00.000Z', table: T('table', 'the table row 7 has a clear name') + '\nseen by mission:fc-202612280000-1' };
for (const n of names) addItem(version, { id: id(n), title: 'A red test', body: body[n] ?? T(n), doneCriterion: 'it passes', contract });
setItem(version, id('repair'), { evidence: 'repaired by #104' }, 'OP'); setItem(version, id('open'), { evidence: 'repaired by #110' }, 'OP');
// How the tests left main. #101 says it, #102 says nothing while the code stands, #103 takes test and code away, #104 is the repair of that very failure,
// #105 names the test it takes away, #106 gives the test another name, #107 moves the file and changes the name, one commit has no pull request.
put('said', 'another case'); land('The disk is read by the caller (#101)');
put('lost', 'another case'); const lost = land('A faster start (#102)');
rmSync(join(repo, 'src/whole.test.ts')); rmSync(join(repo, 'src/whole.ts')); land('One reader for the disk (#103)');
put('repair', 'another case'); land('Main is green again (#104)');
put('named', 'another case'); land('Green main (#105)');
put('renamed', 'the renamed full disk says so to the person', 'another case'); land('Clear words (#106)');
rmSync(join(repo, 'src/moved.test.ts')); put('moved-here', 'the moved disk that is full says so', 'another case'); land('Tidy folders (#107)');
put('beside', 'another case'); // its case stood in the module beside it
rmSync(join(repo, 'src/beside.ts')); land('The scene is removed (#112)');
put('open', 'another case'); const main = land('Drop an obsolete test (#111)');
git('update-ref', 'refs/remotes/origin/main', main);
const texts = { 101: 'The old test is removed: the caller tests it now.', 102: 'Starts in half the time.', 103: '', 104: 'x', 105: 'The test «the named disk is full and says so» was flaky.', 106: 'Better words.', 107: 'Folders.', 111: 'x', 112: '' };
const asked = [];
const store = fileDeskStore(join(root, 'gate-desk')), kinds = loadJobKinds();
const round = at => tickGoneDesk({ version, repo, main, now: new Date(at), policy: { filesPerRound: 40, retryHours: 24, runsPerDay: 100, writeSeconds: 200 }, clock: () => 0, stateRoot: root, store, kinds,
  readPr: pr => ({ state: pr === 110 ? 'OPEN' : 'MERGED', mergeCommit: null, files: [] }), prText: pr => { asked.push(pr); return texts[pr] ?? null; } });
// The desk has no server here: each file that main still has is answered by a report that does not hold the test.
const { offloadOutPaths } = await import('./src/kit/gate-desk/live.ts'), { dirname } = await import('node:path');
const answer = host => { for (const j of store.open().filter(j => j.by === 'gone-faults')) { const path = offloadOutPaths(root, j.key).stdout, f = j.params.file; mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, '<testsuites tests="1"><testsuite name="' + f + '" file="' + f + '" tests="1"><testcase name="another case" file="' + f + '"></testcase></testsuite></testsuites>'); store.write({ ...j, status: 'done', host, result: { rc: 0 } }); } };
const now = Date.now(); let said = round(now);
want('a file that main has no more asks no server', !store.open().some(j => ['src/whole.test.ts', 'src/moved.test.ts'].includes(j.params.file)), store.open().map(j => j.params.file));
const all = [said]; answer('server-a'); all.push(round(now + 1000)); answer('server-b'); all.push(round(now + 2000));
const cell = n => listChecklist(version).items.find(i => i.id === id(n)), why = n => (cell(n).evidence ?? '').split('\n').at(-1);
for (const n of ['said', 'lost', 'whole', 'beside']) want(n + ' ends as done, never green, and names the commit', cell(n).status === 'done' && /main no more/.test(why(n)) && /not a green cell/.test(why(n)) && /taken away by [0-9a-f]{12} \(#1[01][123]\)/.test(why(n)), [cell(n).status, why(n)]);
want('a test of a branch of its own ends as done, never green, and says whose it was', cell('foreign').status === 'done' && /never on main .*reported by mission:fc-202612280000-1 .*not a green cell .*undo/.test(why('foreign')), [cell('foreign').status, why('foreign')]);
for (const [n, word] of [['seen', /no commit was found/], ['table', /no commit was found/], ['repair', /made for this failure/], ['named', /made for this failure/], ['renamed', /another name since .*#106.*the renamed full disk says so to the person/], ['moved', /another name since .*#107.*moved-here/], ['built', /no commit was found/], ['secret', /a person reads it/], ['open', /#110 is still open/]])
  want(n + ' stays and says why', cell(n).status === 'yellow' && word.test(why(n)), [cell(n).status, why(n)]);
want('only the test that went without a word is counted as lost', all.reduce((s, r) => s + (r.testsGone ?? 0), 0) === 4 && all.reduce((s, r) => s + (r.testsLost ?? 0), 0) === 1, all);
if (!failures.length) {
  const { tellTestsLost } = await import('./src/release-loop/tests-lost.ts'), { openMsgStore } = await import('./src/msg/msg-store.ts');
  const told = [tellTestsLost(root, new Date(now + 3000)), tellTestsLost(root, new Date(now + 4000))], mail = openMsgStore(join(root, 'msg', 'messages.db'));
  const letters = mail.db.query("select body from msg_messages where body like 'Tests lost%'").all(); mail.close();
  want('one letter a day with the count, the test and its commit', told[0] === 'told' && told[1] === 'told before' && letters.length === 1 && letters[0].body.includes('1 of 4') && letters[0].body.includes(T('lost')) && letters[0].body.includes(lost.slice(0, 12)) && letters[0].body.includes('src/lost.ts'), [told, letters]);
}
console.log(failures.join('\u2028'));
`;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'A-TEST-THAT-IS-GONE-ENDS-ITS-CELL', title: 'The cell of a red test ends when a landing took the test away, and stays when that landing may have hidden the fault',
  async run(ctx) {
    const r = spawnSync(process.execPath, ['-e', script, ctx.universeRoot], { cwd: resolve(import.meta.dir, '../../../..'), encoding: 'utf8', timeout: 90_000, env: { ...process.env, ELANOUS_STATE_DIR: ctx.universeRoot, ELANOUS_STATE_DIR_SOURCE: 'explicit', ELANOUS_CONFIG_DIR: ctx.universeRoot } });
    ctx.recorder.event('test-gone-round', { seed: ctx.seed, status: r.status });
    const said = r.status === 0 ? r.stdout.trim() : `the round stopped: ${r.stderr.slice(-1500).replaceAll('\n', ' | ')}`;
    return said ? { ok: false, diff: said } : { ok: true };
  },
}];
