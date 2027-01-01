import { expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { LandDeps } from '../land-graph.js';
import { resolveCars, type LivePaths } from './live.js';

// TRAIN-CLOSED-PR-NOT-UNREADABLE (12-10 00:1x KST): 18 of 88 hq-lane lines were MERGED/CLOSED PRs (#44179 · #44216 · #44217 …) —
// prNow answers null for a PR the open-PR snapshot no longer lists, so each stayed queued as «pr unreadable» (transient) and was
// struck every pick (112 loop backoffs while GitHub was healthy).
function world() {
  const root = mkdtempSync(join(tmpdir(), 'closed-pr-'));
  const repo = join(root, 'repo'); mkdirSync(repo);
  spawnSync('git', ['init', '-q', repo]);
  mkdirSync(join(root, 'land-graph'), { recursive: true });
  const paths: LivePaths = { seatState: root, repo, tools: root, stateRoot: root, ledgerFile: join(root, 'land-graph', 'train.jsonl'),
    landLock: join(root, 'land.lk'), predictorFile: join(root, 'p.json'), knowhowFile: join(root, 'k.md') };
  return { root, paths };
}

test('a PR absent from the open list: MERGED / CLOSED = definitive skip · OPEN or unreadable = transient · listed = no direct read', async () => {
  const { root, paths } = world();
  try {
    const asked: number[] = [];
    const states: Record<number, string | null> = { 1: 'MERGED', 2: 'CLOSED', 3: 'OPEN', 4: null };
    const d = { stateRoot: root, now: () => new Date(), prNow: async () => null, listPrs: async () => [{ number: 5 }] } as unknown as LandDeps;
    const r = await resolveCars([1, 2, 3, 4, 5], paths, d, () => {}, (pr) => { asked.push(pr); return states[pr] ?? null; });
    expect(r.cars).toEqual([]);
    expect(r.skipped).toEqual([
      { pr: 1, why: 'state MERGED' },
      { pr: 2, why: 'state CLOSED' },
      { pr: 3, why: 'pr unreadable', transient: true },
      { pr: 4, why: 'pr unreadable', transient: true },
      { pr: 5, why: 'pr unreadable', transient: true },
    ]);
    expect(asked).toEqual([1, 2, 3, 4]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('the open list unreadable → every unresolved PR gets its direct read (never a guess from a missing list)', async () => {
  const { root, paths } = world();
  try {
    const d = { stateRoot: root, now: () => new Date(), prNow: async () => null, listPrs: async () => { throw new Error('cooldown'); } } as unknown as LandDeps;
    const r = await resolveCars([7], paths, d, () => {}, () => 'MERGED');
    expect(r.skipped).toEqual([{ pr: 7, why: 'state MERGED' }]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
