import { expect, test } from 'bun:test';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { effectiveInstanceRoot } from '../../instance/resolve.js';
import { liveGhGovernorPolicy } from '../gh-governor/index.js';
import { snapshotPath } from '../gh-governor/open-pr-snapshot.js';
import { readWorkPullOpenPrs } from './open-pr-pages.js';

test('the work pull does not wait for the refresher when a usable copy exists', () => {
  const slug = 'o/work-pull-known-copy';
  const path = snapshotPath(effectiveInstanceRoot(), { slug });
  mkdirSync(dirname(path), { recursive: true });
  const { ttlSec } = liveGhGovernorPolicy()!.snapshot;
  try {
    writeFileSync(path, JSON.stringify({ v: 1, slug, fetchedAt: Date.now() - (ttlSec + 5) * 1000, prs: [{ number: 7 }], by: 1 }));
    writeFileSync(`${path}.lock`, `${process.pid} ${Date.now()}`); // a live refresher that has not finished
    const budget = 2_000;
    const t0 = performance.now();
    const got = readWorkPullOpenPrs({ args: ['--repo', slug] }, budget);
    expect(got.state.mode).toBe('stale-served');
    expect(got.prs).toHaveLength(1);
    expect(performance.now() - t0).toBeLessThan(budget / 2);
  } finally { rmSync(path, { force: true }); rmSync(`${path}.lock`, { force: true }); }
});
