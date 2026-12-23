// The commits of a body, counted with real git: a merge of main alone is no work, and an unknown main is not «no work» or «work».
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ownCommits } from './capsule-salvage-push.js';

let dir = '', base = '';
const git = (args: readonly string[]) => execFileSync('git', ['-C', dir, '-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
const commit = (file: string) => { writeFileSync(join(dir, file), file); git(['add', '.']); git(['commit', '-qm', file]); return git(['rev-parse', 'HEAD']).trim(); };
/** main moves by one commit after the body's base; the body stands on its own branch at the base. */
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'own-commits-')); execFileSync('git', ['init', '-q', '-b', 'main', dir]);
  base = commit('base'); git(['update-ref', 'refs/remotes/origin/main', commit('later')]); git(['checkout', '-q', '-b', 'body', base]);
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));
const merge = () => git(['merge', '-q', '--no-ff', '-m', 'Merge main', 'refs/remotes/origin/main']);

test('nothing after the base, main itself, and main merged without a change are no work', () => {
  expect(ownCommits(git, base)).toBe('0');
  git(['checkout', '-q', '--detach', 'refs/remotes/origin/main']); expect(ownCommits(git, base)).toBe('0');
  git(['checkout', '-q', 'body']); merge(); expect(ownCommits(git, base)).toBe('0');
});
test('a change stays work with and without a merge of main', () => {
  commit('part'); expect(ownCommits(git, base)).toBe('1');
  merge(); expect(ownCommits(git, base)).toBe('2');
});
test('a repair that only merges main into its pull request did nothing', () => {
  const pr = commit('pr'); merge(); expect(ownCommits(git, pr)).toBe('0');
  commit('fix'); expect(ownCommits(git, pr)).toBe('2');
});
test('without the ref of main the answer is unknown, never a number', () => {
  git(['checkout', '-q', '--detach', 'refs/remotes/origin/main']); git(['update-ref', '-d', 'refs/remotes/origin/main']);
  expect(() => ownCommits(git, base)).toThrow('is not known here');
  expect(ownCommits(git, git(['rev-parse', 'HEAD']).trim())).toBe('0');
});
