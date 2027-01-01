// JUDGE-GIT-FALLS-THROUGH-THE-STORE: `cat-file -e <sha>^{commit}` with «fetch nothing» is answered from what git has shown, on a real repository.
import { expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { commitRememberedHere, loadHqGitOffloadPolicy, memoStats, resetHqGitOffloadMemo } from '../kit/hq-git-offload/index.js';
import { gitAt } from './smart-run.js';

const NO_LAZY = { GIT_NO_LAZY_FETCH: '1' };
function repo() {
  const dir = mkdtempSync(join(tmpdir(), 'here-question-'));
  const g = (...a: string[]) => execFileSync('git', ['-C', dir, ...a], { encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' } }).trim();
  g('init', '-q', '-b', 'main'); writeFileSync(join(dir, 'a.txt'), 'a\n'); g('add', '.'); g('commit', '-q', '-m', 'one');
  const one = g('rev-parse', 'HEAD');
  writeFileSync(join(dir, 'b.txt'), 'b\n'); g('add', '.'); g('commit', '-q', '-m', 'two');
  return { dir, g, one, two: g('rev-parse', 'HEAD') };
}

test('a commit git has shown is «here» without a second git; one it has not shown asks git; «not here» is never kept', () => {
  const r = repo();
  try {
    resetHqGitOffloadMemo();
    const git = gitAt(r.dir), absent = 'f'.repeat(40);
    expect(commitRememberedHere(r.dir, r.one)).toBe(false);
    // the first question asks git and git's yes is written down
    expect(git(['cat-file', '-e', `${r.one}^{commit}`], { env: NO_LAZY }).status).toBe(0);
    expect(commitRememberedHere(r.dir, r.one)).toBe(true);
    const before = memoStats.hit;
    expect(git(['cat-file', '-e', `${r.one}^{commit}`], { env: NO_LAZY }).status).toBe(0);
    expect(memoStats.hit).toBeGreaterThan(before);
    // a commit that is not here: git says no, every time, and nothing is remembered
    expect(git(['cat-file', '-e', `${absent}^{commit}`], { env: NO_LAZY }).status).not.toBe(0);
    expect(commitRememberedHere(r.dir, absent)).toBe(false);
    expect(git(['cat-file', '-e', `${absent}^{commit}`], { env: NO_LAZY }).status).not.toBe(0);
    // any other environment, or another question, goes to git as before
    expect(git(['cat-file', '-e', `${r.two}^{commit}`], { env: { GIT_NO_LAZY_FETCH: '1', GIT_TRACE: '0' } }).status).toBe(0);
    expect(commitRememberedHere(r.dir, r.two)).toBe(false);
    expect(git(['cat-file', '-t', r.one], { env: NO_LAZY }).stdout.trim()).toBe('commit');
  } finally { rmSync(r.dir, { recursive: true, force: true }); }
});

test('the shipped policy keeps the list of files a change adds', () => {
  expect(loadHqGitOffloadPolicy()?.git_memo.commands.diff?.flags).toContain('--diff-filter=A');
});
