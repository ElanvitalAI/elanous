// The line of main is read once and then only made longer (judge-mirror.ts).
import { afterEach, expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { judgeMirror } from './judge-mirror.js';

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

test('a reading counts by the order on main, also when main moved by merges or was rewritten', () => {
  const repo = mkdtempSync(join(tmpdir(), 'judge-line-')); dirs.push(repo);
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  git('init', '-q', '-b', 'main');
  const commit = (name: string) => { git('commit', '-qm', name, '--allow-empty'); return git('rev-parse', 'HEAD'); };
  const land = () => git('update-ref', 'refs/remotes/origin/main', 'HEAD');
  const mirror = judgeMirror(repo, [], join(repo, 'none')), settled = (then: string, landing: string) => mirror.settled!(then, landing);
  const one = commit('one'), two = commit('two'); land();
  expect([settled(two, one), settled(two, two), settled(one, two)]).toEqual([true, true, false]);
  git('checkout', '-qb', 'side'); const side = commit('side'); git('checkout', '-q', 'main'); const three = commit('three'); git('merge', '-q', '--no-ff', '-m', 'merge', 'side'); const four = git('rev-parse', 'HEAD'); land();
  expect([settled(four, one), settled(four, three), settled(three, four), settled(two, three), settled(four, side)]).toEqual([true, true, false, false, false]);
  const five = commit('five'); land();
  expect([settled(five, four), settled(four, five), settled(five, one)]).toEqual([true, false, true]);
  // main rewritten: nothing of the old line is left
  git('reset', '-q', '--hard', two); const other = commit('other'); land();
  expect([settled(other, two), settled(five, one), settled(other, three)]).toEqual([true, false, false]);
  // back to a main that holds the last one only through its second parent
  git('checkout', '-q', '-B', 'main', one); const six = commit('six'); git('merge', '-q', '--no-ff', '-m', 'takes the old main in', other); const seven = git('rev-parse', 'HEAD'); land();
  expect([settled(seven, six), settled(seven, other), settled(seven, one)]).toEqual([true, false, true]);
});
