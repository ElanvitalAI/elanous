import { describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { localGitLatestPath, type LocalGitLatestState, type SnapshotTarget } from '../../kit/gh-governor/open-pr-snapshot.js';
import type { GhGovernorPolicy } from '../../kit/gh-governor/index.js';
import { readSharedPrHeads, sharedMainFresh, type LivePaths } from './live.js';

const TARGET: SnapshotTarget = { slug: null };
const HEAD = 'a'.repeat(40);
const NEXT = 'c'.repeat(40);
const MAIN = 'b'.repeat(40);
const NOW = Date.parse('2026-12-07T12:00:00.000Z');
const POLICY = { localGitLatest: { staleMaxSec: 300 } } as GhGovernorPolicy;

function pathsWith(state: LocalGitLatestState | 'broken' | null): LivePaths {
  const dir = mkdtempSync(join(tmpdir(), 'train-serve-snap-'));
  if (state) {
    const p = localGitLatestPath(dir, TARGET);
    mkdirSync(dirname(p), { recursive: true });
    writeFileSync(p, state === 'broken' ? '{not-json\n' : `${JSON.stringify(state)}\n`);
  }
  return {
    seatState: dir, repo: dir, tools: dir, stateRoot: dir,
    ledgerFile: join(dir, 'train.jsonl'), predictorFile: join(dir, 'p.json'),
    knowhowFile: join(dir, 'k.md'), landLock: join(dir, 'land.lk'),
  };
}

function state(over: Partial<LocalGitLatestState> = {}): LocalGitLatestState {
  return {
    v: 1, slug: null, repo: '/tmp/repo', mainRef: 'refs/remotes/origin/main', mainSha: MAIN,
    prRefPrefix: 'refs/remotes/origin/pr', prHeads: { '7': HEAD },
    lastOkAt: NOW - 1_000, lastTryAt: NOW - 1_000, lastError: null, lastFailure: null, lastRecovery: null,
    refreshes: 1, failures: 0, ...over,
  };
}

function gitFetches(): number {
  const r = spawnSync('ps', ['-ax', '-o', 'command='], { encoding: 'utf8' });
  return (r.stdout ?? '').split('\n').filter(line => /\bgit\b.*\bfetch\b/.test(line) && /train-serve-snap-/.test(line)).length;
}

describe('GIT-OCCAM-TRAIN-SERVE shared snapshot', () => {
  test('a fresh snapshot answers the PR head and spawns no git fetch', () => {
    const paths = pathsWith(state());
    try {
      const heads = readSharedPrHeads(paths, [7, 8], NOW, POLICY);
      expect(heads.get(7)).toBe(HEAD);
      expect(heads.has(8)).toBe(false);
      expect(sharedMainFresh(paths, NOW, POLICY)).toBe(true);
      expect(gitFetches()).toBe(0);
    } finally { rmSync(paths.stateRoot, { recursive: true, force: true }); }
  });

  test('an absent snapshot fails closed (empty, no fetch)', () => {
    const paths = pathsWith(null);
    try {
      expect(readSharedPrHeads(paths, [7], NOW, POLICY).size).toBe(0);
      expect(sharedMainFresh(paths, NOW, POLICY)).toBe(false);
      expect(gitFetches()).toBe(0);
    } finally { rmSync(paths.stateRoot, { recursive: true, force: true }); }
  });

  test('a broken snapshot records the read failure and spawns no git fetch', () => {
    const paths = pathsWith('broken');
    try {
      expect(readSharedPrHeads(paths, [7], NOW, POLICY).size).toBe(0);
      expect(gitFetches()).toBe(0);
    } finally { rmSync(paths.stateRoot, { recursive: true, force: true }); }
  });

  test('a snapshot rewritten while reading returns the head that was written, with no git fetch', () => {
    const paths = pathsWith(state());
    try {
      const p = localGitLatestPath(paths.stateRoot, TARGET);
      writeFileSync(p, `${JSON.stringify(state({ prHeads: { '7': NEXT }, lastOkAt: NOW }))}\n`);
      expect(readSharedPrHeads(paths, [7], NOW, POLICY).get(7)).toBe(NEXT);
      expect(gitFetches()).toBe(0);
    } finally { rmSync(paths.stateRoot, { recursive: true, force: true }); }
  });
});
