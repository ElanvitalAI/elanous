import { expect, test } from 'bun:test';
import { isPureRead, pureOnce } from './pure-once.js';

const a = 'a'.repeat(40), b = 'b'.repeat(40);
test('a read between full commit ids runs once, everything else every time', () => {
  for (const args of [['diff', '--binary', a, b], ['diff', `${a}..${b}`, '--', 'x.ts'], ['merge-base', a, b], ['rev-parse', '--verify', `${a}^{commit}`], ['show', `${a}:src/x.ts`], ['cat-file', 'blob', a], ['cat-file', '-e', `${a}^{commit}`]]) expect([args, isPureRead(args)]).toEqual([args, true]);
  for (const args of [['diff', a], ['diff', '--cached', a, b], ['diff', 'origin/main', a], ['merge-base', 'origin/main', a], ['merge-base', '--all', a, b], ['rev-parse', 'HEAD'], ['rev-parse', '--git-common-dir'], ['ls-remote', 'origin'],
    ['fetch', 'origin', a], ['show', a], ['cat-file', '--batch'], ['rev-list', a], ['diff', '--output=x', a, b]]) expect([args, isPureRead(args)]).toEqual([args, false]);
  let runs = 0, status = 1;
  const git = pureOnce(() => { runs++; return { status, stdout: String(runs), stderr: '' }; });
  git(['merge-base', a, b]); expect(runs).toBe(1);
  status = 0;                                                     // a commit that was missing has arrived
  expect(git(['merge-base', a, b]).stdout).toBe('2'); expect(git(['merge-base', a, b]).stdout).toBe('2');
  git(['patch-id', '--stable'], { input: 'x' }); git(['patch-id', '--stable'], { input: 'y' }); git(['patch-id', '--stable'], { input: 'y' });
  expect(runs).toBe(4);
  git(['rev-parse', 'origin/main']); git(['rev-parse', 'origin/main']); expect(runs).toBe(6);
});
