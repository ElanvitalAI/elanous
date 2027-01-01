import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gitAt } from '../../git-fs/smart-run.js';
import { objectsIn } from './captain.js';
import { codeOfMain } from './captain-run.js';

test('a member reads tracked files of main only, in bounded pieces', () => {
  const calls: string[][] = [];
  const code = codeOfMain(args => {
    calls.push(args);
    if (args[0] === 'show') return { status: 0, stdout: Array.from({ length: 900 }, (_, i) => `line ${i + 1}`).join('\n'), stderr: '' };
    return args[0] === 'grep' ? { status: 0, stdout: 'origin/main:src/a.ts:3:lease\n', stderr: '' } : { status: 1, stdout: '', stderr: '' };
  });
  for (const file of ['/etc/hosts', '../secret', 'src/../../secret', '-x', ':/x']) {
    expect(() => code.read({ file })).toThrow('inside the repository');
    expect(() => code.read({ grep: 'a', path: file })).toThrow('inside the repository');
  }
  expect(calls).toEqual([]);
  expect(code.read({ file: 'src/a.ts', from: 10, lines: 2 })).toBe('src/a.ts lines 10 to 11 of 900\n10: line 10\n11: line 11');
  expect(code.read({ file: 'src/a.ts', lines: 5000 }).split('\n').length).toBe(221);
  expect(code.read({ grep: '--open-files-in-pager=x' })).toBe('src/a.ts:3:lease');
  expect(calls.at(-1)).toEqual(['grep', '-n', '-F', '-I', '-e', '--open-files-in-pager=x', 'origin/main', '--', 'src', 'graphs', 'scripts', 'bin']);
  expect(code.onMain('src/none.ts')).toBe(false);
});

test('an answer that carries several objects, or words around them, is read whole', () => {
  expect(objectsIn('Let me look.{"read":[{"grep":"a } \\" {"}]}{"confirmed":false}')).toEqual([{ read: [{ grep: 'a } " {' }] }, { confirmed: false }]);
  expect(objectsIn('He said "no.')).toEqual([]);
  expect(() => objectsIn('{"a":}')).toThrow();
});

test('a landing proves its case only when it brought the named test', () => {
  const ask = (stdout: string, status = 0) => codeOfMain(() => ({ status, stdout, stderr: '' }));
  expect(ask('abc\n').landedWith(12, 'src/a.test.ts')).toBe(true);
  expect(ask('').landedWith(12, 'src/a.test.ts')).toBe(false);
  expect([ask('abc\n').landedSince(['src/a.ts'], 0), ask('').landedSince(['src/a.ts'], 0)]).toEqual([true, false]);
  expect(() => ask('', 128).landedSince(['src/a.ts'], 0)).toThrow('git log failed');
  expect(() => ask('').landedSince(['../a'], 0)).toThrow('inside the repository');
  expect(() => ask('', 128).landedWith(12, 'src/a.test.ts')).toThrow('git log failed');
});

test('a cause that names a function or a line waits for a landing on it; one that names only the file, for any landing on the file', () => {
  const repo = mkdtempSync(join(tmpdir(), 'named-place-'));
  try {
    const at = Date.parse('2026-12-31T00:00:00Z'), git = (when: number, ...a: string[]) => {
      const date = new Date(when).toISOString(), r = Bun.spawnSync(['git', '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...a], { cwd: repo, env: { ...process.env, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date } });
      if (r.exitCode) throw Error(r.stderr.toString());
    };
    const lines = ['export function pack(a) {', '  return a;', '}', ...Array.from({ length: 40 }, (_, i) => `// ${i}`), 'export function push(b) {', '  return b;', '}'];
    const land = (when: number, change: (l: string[]) => void) => { change(lines); writeFileSync(join(repo, 'a.ts'), `${lines.join('\n')}\n`); git(when, 'add', '.'); git(when, 'commit', '-qm', 'x'); git(when, 'update-ref', 'refs/remotes/origin/main', 'HEAD'); };
    git(at, 'init', '-qb', 'main');
    const code = codeOfMain(gitAt(repo)), asks = () => ['`push` ignores the quota', 'push() ignores it', 'a.ts:45 ignores it', 'pack() drops it', 'a.ts:2 drops it', 'a.ts is wrong', '`gone` is wrong'].map(cause => code.landedSince(['a.ts'], at, cause));
    land(at - 60_000, () => {});   // not-policy: a made-up clock
    expect(asks()).toEqual([false, false, false, false, false, false, false]);
    land(at + 60_000, l => { l[1] = '  return a + 1;'; });   // not-policy: a made-up clock
    expect(asks()).toEqual([false, false, false, true, true, true, true]);
    land(at + 120_000, l => { l.splice(20, 0, '// one more', '// and one'); l[46] = '  return b + 1;'; });   // not-policy: a made-up clock
    expect(asks()).toEqual([true, true, true, true, true, true, true]);
  } finally { rmSync(repo, { recursive: true, force: true }); }
}, 60_000);
