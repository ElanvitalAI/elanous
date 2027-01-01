// PREGATE-RECAP-NAMES — one answer for every gate, on what bun really writes: each case below runs bun on small files.
import { afterAll, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { compareFailures, type TestRun } from './failure-compare.js';

const root = mkdtempSync(join(tmpdir(), 'failure-compare-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));
const HEAD = "import { expect, test } from 'bun:test'; import { spawnSync } from 'node:child_process';\n";
const ok = "test('fine', () => {});\n", bad = (name: string) => `test('${name}', () => expect(1).toBe(2));\n`;
let n = 0;
/** Runs the files with bun, as a gate does. */
function bunRun(files: Record<string, string>): TestRun {
  const cwd = join(root, String(n++)), junit = join(cwd, 'junit.xml'), names = Object.keys(files).filter(f => f.includes('.test.'));
  for (const [file, text] of Object.entries(files)) { mkdirSync(join(cwd, file, '..'), { recursive: true }); writeFileSync(join(cwd, file), HEAD + text); }
  const { CLAUDECODE: _c, AGENT: _a, REPL_ID: _r, ...env } = process.env; // bun leaves its closing list out when an agent runs it
  const r = spawnSync(process.execPath, ['test', '--reporter=junit', '--reporter-outfile=' + junit, ...names.map(f => './' + f)], { cwd, env, encoding: 'utf8' });
  return { log: r.stdout + r.stderr, junit: existsSync(junit) ? readFileSync(junit, 'utf8') : null, files: names };
}
const said = (r: ReturnType<typeof compareFailures>) => [r.preexisting, r.fresh, r.unknown];

test('main fails it too · new · the same name in another file is new', () => {
  const main = bunRun({ 'src/a.test.ts': bad('saves'), 'src/b.test.ts': ok });
  const head = bunRun({ 'src/a.test.ts': bad('saves') + bad('opens'), 'src/b.test.ts': bad('saves') });
  expect(said(compareFailures(head, main))).toEqual([['src/a.test.ts > saves'], ['src/a.test.ts > opens', 'src/b.test.ts > saves'], []]);
  expect(said(compareFailures(head, null))).toEqual([[], [], compareFailures(head).all]);
});

test('a second test of the same name in one file is another test', () => {
  const main = bunRun({ 'src/a.test.ts': bad('saves') + "test('saves', () => {});\n" });
  const head = bunRun({ 'src/a.test.ts': bad('saves') + bad('saves') });
  expect(said(compareFailures(head, main))).toEqual([['src/a.test.ts > saves'], ['src/a.test.ts > saves (2)'], []]);
});

test('what a run inside a test prints is not a failure of this run', () => {
  const inner = "test('runs bun', () => { console.log(spawnSync(process.execPath, ['test', './inner.ts', './loose.ts'], { encoding: 'utf8' }).stderr); });\n";
  const many = Array.from({ length: 30 }, (_, i) => `test('ok ${i}', () => {});\n`).join('');
  const head = bunRun({ 'src/a.test.ts': bad('saves'), 'src/b.test.ts': inner + many + bad('saves'), 'inner.ts': bad('inner') + bad('saves'), 'loose.ts': "Promise.reject(new Error('inner'));\n" });
  for (const printed of ['(fail) inner', '# Unhandled error between tests']) expect(head.log).toContain(printed);
  expect(head.log).toContain('2 tests failed:'); // bun's own closing list
  expect(compareFailures(head).all).toEqual(['src/a.test.ts > saves', 'src/b.test.ts > saves']);
});

test('a run that was cut is not measured, on either side, whatever it printed', () => {
  const files = { 'src/a.test.ts': bad('saves'), 'src/b.test.ts': ok };
  const whole = bunRun(files), cut = bunRun({ ...files, 'src/b.test.ts': "test('leaves', () => { console.log('Ran 2 tests across 2 files. [1ms]'); process.exit(1); });\n" });
  expect(cut.log).toContain('(fail) saves');
  expect(said(compareFailures(cut, whole))).toEqual([[], [], ['the run did not reach its end']]);
  expect(said(compareFailures(whole, cut))).toEqual([[], [], ['src/a.test.ts > saves']]);
});

test('a runner that starts bun more than once: a part that was cut leaves only a gap', () => {
  const a = bunRun({ 'src/a.test.ts': bad('saves') });
  const joined = { ...a, files: ['src/a.test.ts', 'src/b.test.ts'] };
  expect(said(compareFailures(joined, a))).toEqual([['src/a.test.ts > saves'], [], ['src/b.test.ts > gave no result']]);
  const head = bunRun({ 'src/a.test.ts': ok, 'src/b.test.ts': bad('opens') });
  expect(said(compareFailures(head, joined))).toEqual([[], [], ['src/b.test.ts > opens']]);
  // a file without a test is no gap
  expect(compareFailures(bunRun({ 'src/a.test.ts': bad('saves'), 'src/none.test.ts': 'export {};\n' })).all).toEqual(['src/a.test.ts > saves']);
});

test('an error outside any test is judged as well: a file that does not load', () => {
  const broken = "import './nothere';\n";
  const main = bunRun({ 'src/a.test.ts': bad('saves'), 'src/b.test.ts': ok }), head = bunRun({ 'src/a.test.ts': bad('saves'), 'src/b.test.ts': broken });
  const r = compareFailures(head, main);
  expect([r.preexisting, r.fresh.length, r.unknown]).toEqual([['src/a.test.ts > saves'], 1, []]);
  expect(r.fresh[0]).toStartWith("src/b.test.ts > unhandled error between tests: error: Cannot find module './nothere'");
});

const rule = (...rows: string[]) => bunRun({ 'src/r.test.ts': `test('rule', () => expect(${JSON.stringify(rows)}).toEqual([]));\n` });
test('a whole-tree ratchet main fails: an added entry is new, a moved line is not', () => {
  const judge = (head: string[], main: string[]) => { const r = compareFailures(rule(...head), rule(...main), true); return [r.fresh.length, r.grown['src/r.test.ts > rule'] ?? [], r.differs.length]; };
  expect(judge(['src/old.ts:9 x'], ['src/old.ts:3 x'])).toEqual([0, [], 0]);
  expect(judge(['src/old.ts:3 x', 'README.md', 'PLAIN_RULE has no owner'], ['src/old.ts:3 x'])).toEqual([1, ['"README.md"', '"PLAIN_RULE has no owner"'], 0]);
  expect(judge(['src/old.ts:3 x', 'src/old.ts:7 x'], ['src/old.ts:3 x'])).toEqual([1, ['"src/old.ts x"'], 0]); // the same text once more
});

test('a ratchet whose list cannot be read is told, not judged', () => {
  const text = (body: string) => bunRun({ 'src/r.test.ts': `test('rule', () => { ${body} });\n` });
  const differs = (head: string, main: string) => { const r = compareFailures(text(head), text(main), true); return [r.fresh, r.differs]; };
  const told = [[], ['src/r.test.ts > rule']];
  expect(differs("throw Error('4 files break the rule')", "throw Error('3 files break the rule')")).toEqual(told);
  expect(differs("console.log('src/new.ts:4 bad'); expect(true).toBe(false)", "console.log('src/old.ts:4 bad'); expect(true).toBe(false)")).toEqual(told);
  expect(differs("console.log('src/old.ts:9 bad'); expect(true).toBe(false)", "console.log('src/old.ts:4 bad'); expect(true).toBe(false)")).toEqual([[], []]);
});

test('files that ran one by one: an error outside any test is counted in its own run, not only in the last one', () => {
  const loose = bunRun({ 'src/a.test.ts': ok + "Promise.reject(new Error('left alone'));\n" }), known = bunRun({ 'src/b.test.ts': bad('saves') });
  const main = bunRun({ 'src/a.test.ts': ok, 'src/b.test.ts': bad('saves') });
  const head = { log: loose.log + '\n' + known.log, junit: loose.junit + '\n' + known.junit, files: ['src/a.test.ts', 'src/b.test.ts'], parts: [loose, known] };
  const r = compareFailures(head, main);
  expect([r.preexisting, r.fresh.length, r.unknown]).toEqual([['src/b.test.ts > saves'], 1, []]);
  expect(r.fresh[0]).toStartWith('src/a.test.ts > unhandled error between tests: error: left alone');
});

test('identical unhandled errors in one file remain separately attributed', () => {
  const head = bunRun({ 'src/a.test.ts': "Promise.reject(new Error('same')); Promise.reject(new Error('same'));\n" + ok });
  expect(compareFailures(head).all).toEqual([
    'src/a.test.ts > unhandled error between tests: error: same',
    'src/a.test.ts > unhandled error between tests: error: same (2)',
  ]);
});
