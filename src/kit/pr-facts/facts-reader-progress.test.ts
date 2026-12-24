import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { handOffFacts, readWantedFacts } from './facts-reader.js';
import { liveFactsBatch } from './live-reader.js';

const wanted = { version: 'x', prs: [1, 2, 3], at: '' };

test('a tick that comes while the read runs says how far it is; afterwards the report of the read says it', async () => {
  const home = mkdtempSync(join(tmpdir(), 'facts-progress-'));
  try {
    expect(handOffFacts(home, wanted, () => {}).reading).toBeUndefined();
    let passes = 0; const seen: unknown[] = [];
    await readWantedFacts(home, () => { if (passes++) seen.push(handOffFacts(home, wanted, () => {}).reading); return { asked: 4 - passes, published: 1 }; }, 60_000);
    expect(seen).toMatchObject([{ read: 1, of: 3 }, { read: 2, of: 3 }]);
    const after = handOffFacts(home, wanted, () => {});
    expect(after.reading).toBeUndefined();
    expect(after.last).toMatchObject({ asked: 3, published: 3 });
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test('one pass reads the trails of the cells once and opens the cache under every lock', () => {
  const root = mkdtempSync(join(tmpdir(), 'facts-binding-'));
  try {
    const batch = liveFactsBatch(root, 'x', [], new Map()), first = batch.open(), second = batch.open();
    expect(second.sources.trail).toBe(first.sources.trail!);
    expect(second.sources.pipelineCells).toBe(first.sources.pipelineCells!);
    expect(second.cache).not.toBe(first.cache);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 60_000); // the first open loads the land graph
