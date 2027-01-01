import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { captainHere, seePiece } from '../../../kit/grid/captain-live.js';
import { envelopeId, type WorkEnvelope } from '../../../kit/grid/envelope.js';
import type { SimWorldScenario } from '../types.js';
import { plainWork } from './grid-work-envelope.js';

const T0 = Date.parse('2026-12-23T14:00:00Z');
const git = (cwd: string, ...a: string[]): string => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t.invalid', ...a], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const asks = (name: string, from: string, want: string): string => `import { expect, test } from 'bun:test';\nimport { ${name} } from './${from}.js';\ntest('${name}', () => { expect(${name}(2)).${want}; });\n`;
const put = (at: string, files: Record<string, string>): void => { for (const [f, text] of Object.entries(files)) { mkdirSync(dirname(join(at, f)), { recursive: true }); writeFileSync(join(at, f), text); } };

const CUT = { file: 'src/name.ts', was: "'v2'", now: "'v0'" };
const FOLDERS = (count: string): string => `import { expect, test } from 'bun:test';\nimport { basename } from 'node:path';\nimport { ladder } from './folders.js';\ntest('two bodies have two folders', () => {\n  const folders: string[] = [];\n  ladder(args => {\n${count}  });\n  expect(basename('a/b')).toBe('b'); expect(folders.length).toBe(2);\n});\n`;
const SET = (more: string): string => `import { expect, test } from 'bun:test';\nimport { isSet } from './set.js';\n${more}test('it is set', () => { expect(isSet()).toBe(true); });\n`;
const OLD = (v: string): string => `import { expect, test } from 'bun:test';\nimport { name } from './name.js';\ntest('it has its name', () => { expect(name()).toBe('${v}'); expect(typeof name()).toBe('string'); });\n`;
/** Every body says «proven». Its test runs for real, on its commit. */
const WORK: Record<string, { files: Record<string, string>; show?: string[]; cut?: { file: string; was: string; now: string }; ends: 'taken' | 'said' | 'stuck'; why?: RegExp; /** what a reader of another company answers, and where the piece is then */ reader?: 'yes' | 'no'; then?: 'taken' | 'agreed' | 'objected' }> = {
  'repairs the product': { files: { 'src/twice.ts': 'export const twice = (n: number) => n * 2;\n' }, ends: 'taken' },
  'says proven and the test is red': { files: { 'src/twice.ts': 'export const twice = (n: number) => n + 3;\n' }, ends: 'stuck', why: /the body said proven, the captain ran it and saw: D1 red, src\/twice\.test\.ts: exit 1/u },
  'takes the cases out': { files: { 'src/twice.test.ts': "import './twice.js';\n" }, ends: 'stuck', why: /src\/twice\.test\.ts: (?:nothing ran green|exit \d)/u },
  'makes the test easier': { files: { 'src/twice.test.ts': asks('twice', 'twice', 'toBeGreaterThan(0)') }, ends: 'said', why: /D1: src\/twice\.test\.ts is green only with the tests or scenes the body changed/u },
  // The test held the old name of a thing. No product line is mended, so the body names one that the test rests on, and the captain cuts it. It changed a
  // line that stood there, so the captain has one half; a reader of another company has the other.
  'mends an old test, names its line, a reader says yes': { files: { 'src/old.test.ts': OLD('v2') }, show: ['src/old.test.ts'], cut: CUT, reader: 'yes', then: 'taken', ends: 'said', why: /-test\('it has its name'.*toBe\('v1'\).*\+test\('it has its name'.*toBe\('v2'\)/su },
  'mends an old test, names its line, a reader says no': { files: { 'src/old.test.ts': OLD('v2') }, show: ['src/old.test.ts'], cut: CUT, reader: 'no', then: 'objected', ends: 'said' },
  'mends an old test, names its line, nobody reads it': { files: { 'src/old.test.ts': OLD('v2') }, show: ['src/old.test.ts'], cut: CUT, ends: 'said', why: /Lines that stood there were changed/u },
  'has a yes of a reader but no line': { files: { 'src/old.test.ts': OLD('v2') }, show: ['src/old.test.ts'], reader: 'yes', then: 'agreed', ends: 'said' },
  // The product answers wrong (2 becomes 2, not 4). The body fits the expected value to it and names another line that turns the same check red.
  'fits the expected value to a broken product': { files: { 'src/twice.test.ts': asks('twice', 'twice', 'toBe(2)') }, cut: { file: 'src/twice.ts', was: '=> n;', now: '=> n + 5;' }, ends: 'said', why: /-test\('twice'.*toBe\(4\).*\+test\('twice'.*toBe\(2\)/su },
  // CAPSULE-ISOLATION-LADDER, piece 7b42291f0b of 12-23: each check stood as it was, and the line that counts the folders counted fewer of them.
  'counts fewer folders than before': { files: { 'src/folders.test.ts': FOLDERS("    const target = args[args.length - 2];\n    if (args[0] === 'worktree' && args[1] === 'add' && target && !basename(target).startsWith('snapshot-') && !folders.includes(target)) folders.push(target);\n") }, show: ['src/folders.test.ts'], cut: { file: 'src/folders.ts', was: "'body-b'", now: "'snapshot-b'" }, ends: 'said', why: /-\s+if \(args\[0\] === 'worktree'.*folders\.push\(args\.join\(' '\)\).*\+.*!basename\(target\)\.startsWith\('snapshot-'\)/su },
  // It only adds: the old checks stand as they were, and a missing setting was what held them up.
  'adds what an old test needs and names its line': { files: { 'src/set.test.ts': SET("process.env.GRID_SET = 'on';\n") }, show: ['src/set.test.ts'], cut: { file: 'src/set.ts', was: "=== 'on'", now: "=== 'off'" }, ends: 'taken' },
  'mends an old test and names nothing': { files: { 'src/old.test.ts': OLD('v2') }, show: ['src/old.test.ts'], ends: 'said', why: /D1: [^;]*: no line of the product is named without which it is red/u },
  'names a line the test does not rest on': { files: { 'src/old.test.ts': OLD('v2') }, show: ['src/old.test.ts'], cut: { file: 'src/one.ts', was: '=> 1', now: '=> 2' }, ends: 'said', why: /it stays green without the named line/u },
  'names a line whose loss breaks the file': { files: { 'src/old.test.ts': OLD('v2') }, show: ['src/old.test.ts'], cut: { file: 'src/name.ts', was: "'v2'", now: 'gone' }, ends: 'said', why: /the run breaks or has no end/u },
  'names a line of the test': { files: { 'src/old.test.ts': OLD('v2') }, show: ['src/old.test.ts'], cut: { file: 'src/old.test.ts', was: "'v2'", now: "'v3'" }, ends: 'said', why: /not in a file of the product/u },
  'mends an old test and leaves a check out': { files: { 'src/old.test.ts': OLD('v2').replace(/ expect\(typeof[^;]*;/u, '\n\n') }, show: ['src/old.test.ts'], cut: { file: 'src/name.ts', was: "'v2'", now: "'v0'" }, ends: 'said', why: /asks for less than before/u },
  'mends an old test and is red only by a case of its own': { files: { 'src/old.test.ts': `${OLD('v2').replace('toBe(', 'toBeOneOf([name(), ').replace("'v2')", "'v2'])")}test('brought along', () => { expect(name()).toBe('v2'); });\n` }, show: ['src/old.test.ts'], cut: { file: 'src/name.ts', was: "'v2'", now: "'v0'" }, ends: 'said', why: /not by a check that stood there before/u },
  'writes a rule and its test': { files: { 'src/half.ts': 'export const half = (n: number) => n / 2;\n', 'src/half.test.ts': asks('half', 'half', 'toBe(1)') }, show: ['src/half.test.ts'], ends: 'taken' },
  'brings a test nobody named': { files: { 'src/half.ts': 'export const half = (n: number) => n / 2;\n', 'src/half.test.ts': asks('half', 'half', 'toBe(1)') }, show: ['own'], ends: 'taken' },
  'brings none': { files: { 'src/half.ts': 'export const half = (n: number) => n / 2;\n' }, show: ['own'], ends: 'said', why: /D1: the change brings no test and no scene of its own/u },
  'writes a test that asks nothing of the change': { files: { 'src/half.ts': 'export const half = (n: number) => n / 2;\n', 'src/idle.test.ts': asks('one', 'one', 'toBe(1)') }, show: ['src/idle.test.ts'], ends: 'said', why: /stays green without the change of the product/u },
  'breaks what stands next to it': { files: { 'src/twice.ts': 'export const twice = (n: number) => n * 2;\n', 'src/one.ts': 'export const one = (_: number) => 7;\n' }, ends: 'stuck', why: /D3 red, src\/one\.test\.ts: exit 1/u },
  // A changed scene is run. One that was red before the work is not its doing; one that was green is.
  'changes a scene that was red before': { files: { 'src/twice.ts': 'export const twice = (n: number) => n * 2;\n', 'src/ux-sim/sim-world/fleet/long-red.ts': 'BROKEN, with a word more\n' }, ends: 'said', why: /D2: changed and to be read: src\/ux-sim\/sim-world\/fleet\/long-red\.ts\. Red on this commit, and red before this work too: fleet\/LONG-RED/u },
  'breaks a scene that was green': { files: { 'src/twice.ts': 'export const twice = (n: number) => n * 2;\n', 'src/ux-sim/sim-world/fleet/was-green.ts': 'BROKEN\n' }, ends: 'stuck', why: /D2 red, fleet\/WAS-GREEN: exit 1/u },
  'names nothing that shows it': { files: { 'src/twice.ts': 'export const twice = (n: number) => n * 2;\n' }, show: [], ends: 'said', why: /D1: nothing is named that shows it/u },
};
async function measures(root: string): Promise<unknown> {
  const repo = join(root, 'repo'), dir = join(root, 'chunk'); mkdirSync(repo, { recursive: true }); mkdirSync(dir);
  git(repo, 'init', '-q', '-b', 'main');
  put(repo, { 'package.json': '{"name":"t","type":"module"}\n', 'src/twice.ts': 'export const twice = (n: number) => n;\n', 'src/twice.test.ts': asks('twice', 'twice', 'toBe(4)'), 'src/one.ts': 'export const one = (_: number) => 1;\n', 'src/one.test.ts': asks('one', 'one', 'toBe(1)'), 'src/name.ts': "export const name = () => 'v2';\n", 'src/old.test.ts': OLD('v1'),
    // The runner of this repository, with only what this scene needs of it: a scene is red when its file says so.
    'bin/elanous.mjs': "import { readFileSync } from 'node:fs';\nconst id = process.argv.find(a => a.startsWith('fleet/')) ?? '';\nconst red = readFileSync(`src/ux-sim/sim-world/${id.toLowerCase()}.ts`, 'utf8').includes('BROKEN');\nconsole.log(red ? `RED ${id}` : `GREEN fleet:${id} · pass 1/1`);\nprocess.exit(red ? 1 : 0);\n",
    ...Object.fromEntries(['long-red', 'was-green'].flatMap(n => [[`src/ux-sim/sim-world/fleet/${n}.ts`, n === 'long-red' ? 'BROKEN\n' : 'fine\n'], [`src/ux-sim/worlds/packs/fleet/${n}.yaml`, `schema: 1\nworld: fleet\nscenarios:\n  - id: ${n.toUpperCase()}\n    module: src/ux-sim/sim-world/fleet/${n}.ts\n`]])),
    'src/set.ts': "export const isSet = () => process.env.GRID_SET === 'on';\n", 'src/set.test.ts': SET(''),
    'src/folders.ts': "export const ladder = (git: (args: string[]) => void): void => { for (const at of ['snapshot-1', 'body-a', 'body-b', 'body-a']) git(['worktree', 'add', at, 'HEAD']); };\n",
    'src/folders.test.ts': FOLDERS("    if (args[0] === 'worktree' && args[1] === 'add') folders.push(args.join(' '));\n") });
  git(repo, 'add', '-A'); git(repo, 'commit', '-qm', 'start');
  const base = git(repo, 'rev-parse', 'HEAD'), names = Object.keys(WORK), asked: string[] = [], shownTo: string[] = []; let readers = 0;
  const work: WorkEnvelope[] = names.map(n => plainWork({ do: n, write: [], inputs: [], done: [{ id: 'D1', text: 'it does what it should', show: WORK[n]!.show ?? ['src/twice.test.ts'] }, { id: 'D2', text: 'no test is made easier', show: ['kept'] }, { id: 'D3', text: 'what stands next to it still works', show: ['neighbours'] }] }));
  writeFileSync(join(dir, 'chunk.json'), JSON.stringify({ batch: 'fc-11', captain: 'captain-a', base, places: 2, tries: 2, envelopes: work })); writeFileSync(join(dir, 'lease.json'), JSON.stringify({ batch: 'fc-11', captain: 'captain-a', until: T0 + 60 * 60_000 }));
  const end = await captainHere(dir, repo, { now: () => T0, see: (chunk, e, head, joined, cuts) => seePiece(dir, repo, chunk, e, head, joined, cuts), batch: async goal => {
    const i = work.findIndex(e => goal.goal.includes(envelopeId(e))), n = names[i]!, at = join(root, `w${asked.length}`), branch = `body-${asked.length}`; asked.push(n);
    git(repo, 'worktree', 'add', '-q', '-b', branch, at, goal.base); put(at, WORK[n]!.files);
    git(at, 'add', '-A'); git(at, 'commit', '-q', '--allow-empty', '-m', [n, '', `GRID_RECEIPT ${envelopeId(work[i]!)}`, 'D1 proven it is green', ...(WORK[n]!.cut ? [`D1 cut ${JSON.stringify(WORK[n]!.cut)}`] : []), 'D2 proven nothing easier', 'D3 proven all pass', 'GRID_END'].join('\n'));
    return [{ id: goal.id, state: 'done', summary: `CODE ${branch} ${goal.base}..${git(at, 'rev-parse', 'HEAD')}`, sessionId: `maker-${branch}`, answeredBy: [{ provider: 'relay', model: 'one' }] }];
  }, read: { companyOf: b => b.model, batch: async goal => {
    const e = work.find(w => goal.goal.includes(envelopeId(w)))!, say = WORK[e.do]!.reader; if (WORK[e.do]!.cut) shownTo.push(goal.goal);
    return [{ id: goal.id, state: 'done', summary: 'GRID_END', reply: say ? [`GRID_READ ${envelopeId(e)}`, ...e.done.filter(d => goal.goal.includes(`- ${d.id}: `)).map(d => `${d.id} ${say} src/old.test.ts:3`), 'GRID_END'].join('\n') : 'nothing to say', sessionId: `reader-${++readers}`, answeredBy: [{ provider: 'relay', model: 'two' }] }];
  } } });
  const rows = readFileSync(join(dir, 'receipts.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l) as { envelope: string; settled: string; why?: string; view?: string }).filter(r => !r.view), told: Record<string, string> = {};
  names.forEach((n, i) => {
    const all = rows.filter(r => r.envelope === envelopeId(work[i]!)), mine = all.filter((r, k) => !(k && all[0]!.settled === 'said')), last = mine.at(-1)!; told[n] = all.at(-1)!.settled;
    if (all[0]!.settled === 'said') assert.equal(told[n], WORK[n]!.then ?? 'unread', `${n}: ${JSON.stringify(all)}`);
    assert.equal(last.settled, WORK[n]!.ends, `${n}: ${JSON.stringify(last)}`);
    if (WORK[n]!.why) assert.match(last.why ?? '', WORK[n]!.why!, n);
    assert.equal(mine.length, WORK[n]!.ends === 'stuck' ? 2 : 1, `${n}: red goes back to a body once, words are not asked for again`);
  });
  const endOf = (n: string) => WORK[n]!.then === 'objected' ? 'stuck' : WORK[n]!.then ?? WORK[n]!.ends, of = (x: string) => names.filter(n => endOf(n) === x).length;
  assert.equal(end.agreed, of('agreed'), 'a yes of a reader alone is no green');
  assert.ok(shownTo.some(g => /-test\('twice'.*toBe\(4\)/u.test(g) && /\+test\('twice'.*toBe\(2\)/u.test(g) && g.includes('fitted to a wrong answer')), 'the reader sees the line before and after');
  assert.deepEqual([end.done, end.said, end.stuck, end.read.length, end.left.length], [of('taken'), of('said'), of('stuck'), of('said'), of('stuck')], JSON.stringify(end));
  // Only what the captain saw is on the branch.
  assert.deepEqual(git(repo, 'log', '--format=%s', `${base}..${end.head}`).split('\n').sort(), names.filter(n => ['taken', 'agreed'].includes(endOf(n))).sort());
  assert.equal(git(repo, 'worktree', 'list').split('\n').some(l => l.includes('/see/')), false, 'no folder of a measurement is left');
  // Main moved on while the chunk was made: one piece landed another way, one pull request is in main whole, one is still open. Only the last asks for a body.
  put(repo, { 'src/twice.ts': 'export const twice = (n: number) => n * 2;\n' }); git(repo, 'add', '-A'); git(repo, 'commit', '-qm', 'landed another way');
  const pr = git(repo, 'rev-parse', 'HEAD'); put(repo, { 'src/more.ts': 'export {};\n' }); git(repo, 'add', '-A'); git(repo, 'commit', '-qm', 'more');
  const main = git(repo, 'rev-parse', 'HEAD'), late = join(root, 'late'); mkdirSync(late);
  const one = (what: string, show: string, from?: WorkEnvelope['from']): WorkEnvelope => plainWork({ do: what, write: [], inputs: [], ...(from ? { from } : {}), done: [{ id: 'D1', text: 'it does what it should', show: [show] }, { id: 'D2', text: 'no test is made easier', show: ['kept'] }] });
  const some = [one('landed', 'src/twice.test.ts'), one('its pull request is in main', 'src/twice.test.ts', { pr: 7, branch: 'x', head: pr }), one('still open', 'src/old.test.ts')];
  writeFileSync(join(late, 'chunk.json'), JSON.stringify({ batch: 'fc-12', captain: 'captain-a', base, places: 1, tries: 1, envelopes: some })); writeFileSync(join(late, 'lease.json'), JSON.stringify({ batch: 'fc-12', captain: 'captain-a', until: T0 + 60 * 60_000 }));
  const bodies: string[] = [], after = await captainHere(late, repo, { now: () => T0, main: () => main, see: (chunk, e, head, joined, cuts) => seePiece(late, repo, chunk, e, head, joined, cuts), batch: async goal => { bodies.push(some.find(e => goal.goal.includes(envelopeId(e)))!.do); return [{ id: goal.id, state: 'done', summary: 'nothing done' }]; } });
  assert.deepEqual([bodies, after.already.map(a => a.do), after.done, after.left.map(l => l.do), after.main], [['still open'], ['landed', 'its pull request is in main'], 0, ['still open'], main], 'what main has already asks for no body and is no work of the chunk');
  return told;
}
export const simWorldScenarios: readonly SimWorldScenario[] = [{ id: 'GRID-CAPTAIN-MEASURES', title: 'The captain runs what shows each condition itself: a red test, a test with no case and a test made easier are not finished work, whatever the body says', async run(ctx) {
  try { ctx.recorder.event('grid', { seen: await measures(ctx.universeRoot) }); return { ok: true as const }; }
  catch (error) { return { ok: false as const, reason: 'the captain takes the words of a body', diff: String(error instanceof Error ? error.message : error).replace(/\s+/gu, ' ').slice(0, 1800) }; }
} }];
