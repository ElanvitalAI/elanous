import { expect, test } from 'bun:test';
import { salvageAndRemoveCapsuleWorktree } from './fleet-child-harness-worktree.js';
import { loadElanWorkdirPolicy, resolveCurrentElanWorkdir } from './workdir-contract.js';

test('worktree cleanup preserves the checkout when saving it fails', () => {
  const repo = '/synthetic/repo';
  const worktree = '/synthetic/capsule';
  const workdir = resolveCurrentElanWorkdir({ run: 'test-cleanup', repo, base: { ref: 'HEAD', sha: 'base' } }, loadElanWorkdirPolicy());
  const calls: string[][] = [];
  const result = salvageAndRemoveCapsuleWorktree({
    repo, worktree, workdir, salvageDir: '/synthetic/salvage', baseSha: 'base',
    ended: 'done', endState: 'done', endReason: undefined,
  }, (cwd, args) => {
    calls.push([cwd, ...args]);
    throw new Error('git read failed');
  }, () => new Date(0));
  expect(result).toEqual({ salvaged: [], removed: [], left: [{ path: worktree, reason: 'salvage failed: git read failed' }] });
  expect(calls).toEqual([[worktree, 'rev-list', '--parents', 'base..HEAD']]);
});
