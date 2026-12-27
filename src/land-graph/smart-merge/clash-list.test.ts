import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { expect, test } from 'bun:test';
import { liveGhGovernorPolicy } from '../../kit/gh-governor/index.js';
import { readOpenPrSnapshot, snapshotPath } from '../../kit/gh-governor/open-pr-snapshot.js';
import { clashList } from './head-move-clock.js';
import { loadSmartMergeGraphPolicy } from './live.js';

test('the list of open pull requests that took minutes to read is still a list to hand out from; one past the policy age is none', () => {
  const root = mkdtempSync(join(tmpdir(), 'clash-list-')), t = { slug: 'o/r' }, now = Date.now(), max = loadSmartMergeGraphPolicy().headMoveListMaxMin * 60, policy = liveGhGovernorPolicy()!;
  try {
    const path = snapshotPath(root, t); mkdirSync(dirname(path), { recursive: true });
    const read = (ageSec: number) => {
      writeFileSync(path, JSON.stringify({ v: 1, slug: t.slug, fetchedAt: now - ageSec * 1000, askedAt: now - ageSec * 1000, prs: [], by: 1 }));
      let asked = 0;
      const snap = (() => { try { return readOpenPrSnapshot(t, { stateRoot: root, now: () => now, policy, sleep: () => {}, timeoutMs: max * 1000, copyMaxAgeSec: max, run: () => { asked++; throw Error('GitHub is not asked here'); } }); } catch { return null; } })();
      return { snap, asked };
    };
    const old = read(policy.snapshot.ttlSec + 200); // not-policy: 12-25 16:32: read in 260 s, old after 60
    expect(old.snap?.source).toBe('stale'); expect(old.asked).toBe(0);
    expect(clashList(old.snap!, now)).toEqual([]);
    expect(clashList({ prs: [1], fetchedAt: now - max * 1000 }, now)).toBeNull();
  } finally { rmSync(root, { recursive: true, force: true }); }
});
