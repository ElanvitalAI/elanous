import { expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseFailureAttempts } from './review-pregate-parser.js';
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
