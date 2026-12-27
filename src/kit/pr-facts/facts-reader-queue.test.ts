import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { factsQueueRevision, handOffFacts, readWantedFacts } from './facts-reader.js';

const wanted = (prs: readonly number[], version = 'v') => ({ version, prs, at: '' });

test('event jobs lead the remaining full list', async () => {
  const home = mkdtempSync(join(tmpdir(), 'facts-queue-'));
  try {
    const full = Array.from({ length: 500 }, (_, i) => i + 1); // not-policy: large reading list fixture
    const event = [501, 502, 503];
    handOffFacts(home, wanted(full), () => {});
    handOffFacts(home, wanted(event), () => {}, { partial: true });
    const seen: Array<readonly number[]> = [];
    await readWantedFacts(home, w => {
      seen.push(w.prs);
      return seen.length === 1 ? { asked: w.prs.length, published: event.length, completed: event } : { asked: w.prs.length, published: 0 };
    }, 60_000); // not-policy: allow the second pass
    expect(seen).toEqual([[...event, ...full], full]);
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test('overlapping handoffs and publication preserve unread jobs and suppress stale requests', async () => {
  const home = mkdtempSync(join(tmpdir(), 'facts-queue-race-'));
  try {
    const original = [1, 2, 3], added = [4, 5], staleRevision = factsQueueRevision(home);
    handOffFacts(home, wanted(original), () => {});
    await readWantedFacts(home, w => {
      handOffFacts(home, wanted([4, 1]), () => {}, { partial: true, since: staleRevision });
      handOffFacts(home, wanted([5, 4]), () => {}, { partial: true, since: staleRevision });
      return { asked: w.prs.length, published: 1, completed: [1] };
    });
    handOffFacts(home, wanted([1, ...added]), () => {}, { partial: true, since: staleRevision });
    let remaining: readonly number[] = [];
    await readWantedFacts(home, w => { remaining = w.prs; return { asked: w.prs.length, published: 0 }; });
    expect(remaining).toEqual([4, 5, 2, 3]);
    handOffFacts(home, wanted([7], 'next'), () => {}, { partial: true });
    await readWantedFacts(home, w => { remaining = w.prs; return { asked: w.prs.length, published: 0 }; });
    expect(remaining).toEqual([7]);
    handOffFacts(home, wanted([8]), () => {});
    await readWantedFacts(home, w => { remaining = w.prs; return { asked: w.prs.length, published: 0 }; });
    expect(remaining).toEqual([8]);
  } finally { rmSync(home, { recursive: true, force: true }); }
});
