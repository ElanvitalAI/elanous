import { expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseFailureAttempts } from './review-pregate-parser.js';
import { extractGateTestFailures } from '../src/self-implement/gate-baseline.js';
import { classifyPregateRed } from '../src/kit/fleet-conductor/pregate-red.js';
import { createHash } from 'node:crypto';
import { parseFailureAttempts as dispatchAttempts, parseFailures, parseTimedOutFailures } from './release-loop/gate-diff.js';

test('serialized focused parser preserves root and nested JS and TS failure identities', () => {
  const output = [
    'root.test.js:',
    '(fail) suite > root JS [1.3ms]',
    './root.test.ts:',
    '(fail) suite > root TS [0.01s]',
    'nested/a.test.mjs:',
    '\x1b[31m(fail) nested JS [1ms]\x1b[0m',
    'nested/b.test.tsx:',
    '(fail) nested TS [2ms]',
    '(fail) nested TS [3ms]',
    '(pass) mentions (fail) in its title [4ms]',
    '  (fail) diagnostic text [5ms]',
  ].join('\r\n');
  const expected = [
    'root.test.js > suite > root JS',
    'root.test.ts > suite > root TS',
    'nested/a.test.mjs > nested JS',
    'nested/b.test.tsx > nested TS',
    'nested/b.test.tsx > nested TS',
  ];
  const cwd = mkdtempSync(join(tmpdir(), 'review-pregate-parser-'));
  try {
    const result = spawnSync(process.execPath, ['-e',
      `console.log(JSON.stringify((${parseFailureAttempts.toString()})(await Bun.stdin.text())))`],
    { cwd, input: output, encoding: 'utf8' });
    expect(result.stderr).toBe('');
    expect(result.status).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual(expected);
    expect(dispatchAttempts(output)).toEqual(expected);
    expect(parseFailures(output)).toEqual([...new Set(expected)].sort());
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});

test('orphan rows and unrelated diagnostic text retain dispatch behavior', () => {
  expect(parseFailureAttempts('(fail) orphan [1ms]\nordinary.js:\n(fail) still orphan')).toEqual([]);
  expect(parseFailureAttempts('src/a.test.ts:\n(pass) misleading.test.js:\n  indented diagnostic.test.ts:\n  (fail) diagnostic\n(fail) actual\r'))
    .toEqual(['src/a.test.ts > actual']);
});

const recapJunit = '<testsuites>'
  + '<testsuite name="src/a.test.ts" file="src/a.test.ts"><testcase name="saves" file="src/a.test.ts" time="0.001"><failure message="m"/></testcase></testsuite>'
  + '<testsuite name="src/b.test.ts" file="src/b.test.ts">'
  + '<testcase name="saves" file="src/b.test.ts" time="0.001"><failure message="m"/></testcase>'
  + '<testcase name="inner" file="src/b.test.ts" time="0.001"><failure message="m"/></testcase>'
  + '<testcase name="opens" file="src/b.test.ts" time="0.001"><failure message="m"/></testcase>'
  + '</testsuite></testsuites>';
const recapLog = 'src/a.test.ts:\n(fail) saves [1ms]\nsrc/b.test.ts:\n(fail) saves [1ms]\n'
  // a test that itself ran bun prints the same header: the failure after it is still a failure
  + '1 tests failed:\n(fail) inner [1ms]\n(fail) opens [1ms]\nsrc/z.test.ts:\n(pass) ok [1ms]\n\n'
  + '3 tests failed:\n(fail) saves [1ms]\n(fail) saves [1ms]\n(fail) opens [1ms]\n\n 1 pass\n 3 fail\nRan 4 tests across 3 files. [9ms]\n';
const recapNames = ['src/a.test.ts > saves', 'src/b.test.ts > inner', 'src/b.test.ts > opens', 'src/b.test.ts > saves'];
test("bun's closing list adds no failure under the last file when judged from junit, in every reader", () => {
  expect(parseFailures(recapLog, recapJunit)).toEqual(recapNames);
  expect(parseFailureAttempts(recapLog, undefined, recapJunit)).toHaveLength(4);
  expect(extractGateTestFailures(recapLog, undefined, recapJunit).map(f => f.name).sort()).toEqual(recapNames);
});

test('pregate classifies a no-JUnit Bun timeout recap without counting it twice', () => {
  const raw = 'src/a.test.ts:\n(fail) slow [1ms]\n^ this test timed out after 1ms.\n\n1 tests failed:\n(fail) slow [1ms]\n\n 0 pass\n 1 fail\nRan 1 test across 1 file.\n';
  const sha = (s: string) => createHash('sha256').update(s).digest('hex');
  const receipt = JSON.stringify({ pr: 1, head: 'head', status: 'RED', failure: 'FOCUSED_NEW_FAILURE', steps: [{ name: 'focused', exit: 1 }], rawSha256: { 'focused.raw': sha(raw) } });
  expect(classifyPregateRed(sha(receipt), receipt, raw, 1, 'head')).toBe('timeout-only');
  expect(classifyPregateRed('bad', receipt, raw, 1, 'head')).toBe('unreadable');
});

test('timeout attribution uses the same root and nested file identities', () => {
  const output = 'root.test.js:\n(fail) first [1ms]\n^ this test timed out after 1ms.\n'
    + '(pass) mentions (fail) [1ms]\n^ this test timed out after 1ms.\n'
    + './nested/a.spec.cts:\n(fail) second [1ms]\n^ this test timed out after 1ms.\n';
  expect(parseTimedOutFailures(output)).toEqual(['nested/a.spec.cts > second', 'root.test.js > first']);
});

test('serialized dispatch parser attributes real Bun failures across focused files', () => {
  const cwd = mkdtempSync(join(tmpdir(), 'review-pregate-parser-'));
  try {
    mkdirSync(join(cwd, 'nested dir'));
    const files = ['my fixture.test.js', 'nested dir/a.test.ts', 'nested dir/worker.spec.ts'];
    for (const [index, file] of files.entries()) {
      writeFileSync(join(cwd, file),
        `import { expect, test } from 'bun:test'; test('failure ${index}', () => expect(0).toBe(1));`);
    }
    const run = spawnSync(process.execPath, ['test', ...files.map(file => './' + file)], {
      cwd, encoding: 'utf8', timeout: 15_000,
    });
    expect(run.error).toBeUndefined();
    expect(run.status).toBe(1);
    const parsed = spawnSync(process.execPath, ['-e',
      `console.log(JSON.stringify((${dispatchAttempts.toString()})(await Bun.stdin.text())))`], {
      cwd, input: run.stdout + run.stderr, encoding: 'utf8', timeout: 15_000,
    });
    expect(parsed.stderr).toBe('');
    expect(parsed.status).toBe(0);
    expect(JSON.parse(parsed.stdout).sort()).toEqual([
      'my fixture.test.js > failure 0',
      'nested dir/a.test.ts > failure 1',
      'nested dir/worker.spec.ts > failure 2',
    ]);
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});

test('a failure after a run inside a test keeps its name even with identical name and time when judged from junit', () => {
  const inner = '1 tests failed:\n(fail) saves [1ms]\n\n 1 fail\nRan 1 test across 1 file. [1ms]\n';
  const outer = `src/a.test.ts:\n(fail) saves [1ms]\nsrc/b.test.ts:\n${inner}(fail) saves [1ms]\n`;
  const outerJunit = '<testsuites>'
    + '<testsuite name="src/a.test.ts" file="src/a.test.ts"><testcase name="saves" file="src/a.test.ts" time="0.001"><failure message="m"/></testcase></testsuite>'
    + '<testsuite name="src/b.test.ts" file="src/b.test.ts"><testcase name="saves" file="src/b.test.ts" time="0.001"><failure message="m"/></testcase></testsuite>'
    + '</testsuites>';
  const both = ['src/a.test.ts > saves', 'src/b.test.ts > saves'];
  expect(parseFailures(outer, outerJunit)).toEqual(both);
  expect([...new Set(extractGateTestFailures(outer, undefined, outerJunit).map(f => f.name))]).toEqual(both);
});
