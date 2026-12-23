import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { keptReasonScene } from '../ux-sim/sim-world/fleet/capsule-kept-reason-one-line.js';
import { expect, test } from 'bun:test';
import { freshCapsuleMain, salvageAndRemoveCapsuleWorktree } from './fleet-child-harness-worktree.js';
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

test('kept reasons are one line and truncate at word boundaries', () => {
  const root = mkdtempSync(join(tmpdir(), 'kept-reason-'));
  try {
    const result = keptReasonScene(root);
    expect(result.actual).toEqual(result.expected);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('unreadable or malformed remote main is refused', () => {
  for (const response of ['', 'unknown', 'broken line', `${'a'.repeat(40)}\trefs/heads/other`]) {
    expect(() => freshCapsuleMain('/synthetic', () => response)).toThrow('subagent-main-unavailable');
  }
  expect(() => freshCapsuleMain('/synthetic', () => { throw Error('timeout'); })).toThrow('subagent-main-unavailable');
});
