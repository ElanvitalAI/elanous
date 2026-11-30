// LOOP-TICK-ORPHANS (11-30): readers that never remove a tree (feature-overlap) pick worktrees by branch BEFORE any git call
// and read head ⊕ branch only. Real git in a temp tree · synthetic seat ZZ-H-07 · literal expectations.
import { afterAll, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { findWorktrees, worktreeBranchFromFiles } from './live.js';

const ENV = { ...process.env, GIT_AUTHOR_NAME: 'sim', GIT_AUTHOR_EMAIL: 'sim@example.invalid', GIT_COMMITTER_NAME: 'sim', GIT_COMMITTER_EMAIL: 'sim@example.invalid' };
const g = (cwd: string, ...args: string[]): string => {
  const r = spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf8', env: ENV });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
  return String(r.stdout).trim();
};
const roots: string[] = [];
afterAll(() => { for (const r of roots) rmSync(r, { recursive: true, force: true }); });

function scene() {
  const root = mkdtempSync(join(tmpdir(), 'find-wt-light-')); roots.push(root);
  const repo = join(root, 'repo'); spawnSync('git', ['init', '-q', '-b', 'main', repo], { env: ENV });
  writeFileSync(join(repo, 'a.txt'), 'a\n'); g(repo, 'add', '-A'); g(repo, 'commit', '-q', '-m', 'base');
  const seatDir = join(root, 'seats', 'ZZ-H-07'); mkdirSync(seatDir, { recursive: true });
  g(repo, 'worktree', 'add', '-q', '-b', 'feat/cell-a-x', join(seatDir, 'wt-a'), 'main');
  g(repo, 'worktree', 'add', '-q', '-b', 'feat/other-y', join(seatDir, 'wt-b'), 'main');
  g(repo, 'worktree', 'add', '-q', '--detach', join(seatDir, 'wt-c'), 'main');
  return { root, seatDir, head: g(repo, 'rev-parse', 'HEAD') };
}

test('the branch is read from the worktree HEAD file (detached = null)', () => {
  const s = scene();
  expect(worktreeBranchFromFiles(join(s.seatDir, 'wt-a'))).toBe('feat/cell-a-x');
  expect(worktreeBranchFromFiles(join(s.seatDir, 'wt-b'))).toBe('feat/other-y');
  expect(worktreeBranchFromFiles(join(s.seatDir, 'wt-c'))).toBeNull();
  expect(worktreeBranchFromFiles(join(s.root, 'nowhere'))).toBeNull();
});

test('branch filter ⊕ light: only the matching tree, head ⊕ branch, conservative flags', () => {
  const s = scene();
  const found = findWorktrees(s.seatDir, 4, join(s.root, 'seats'), { branch: b => b.includes('cell-a'), light: true, timeoutMs: 15_000 }); // 출처: #41019 LOOP-TICK-ORPHANS — literal sim bound
  expect(found).toEqual([{ path: join(s.seatDir, 'wt-a'), branch: 'feat/cell-a-x', head: s.head, dirty: true, unpushed: 1, ignored: true }]);
});

test('without options every tree is still described in full (the return ritual is unchanged)', () => {
  const s = scene();
  const found = findWorktrees(s.seatDir, 4, join(s.root, 'seats')).map(w => [w.branch, w.dirty, w.ignored]).sort();
  expect(found).toEqual([[null, false, false], ['feat/cell-a-x', false, false], ['feat/other-y', false, false]]);
});
