import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { carryingIsOver, carryOnce, type CarryBook, type CarryPorts } from './carry.js';

test('an unreadable gathered receipt holds the captain and is never treated as an empty result', async () => {
  const root = mkdtempSync(join(tmpdir(), 'grid-gather-'));
  try {
    const book = { batch: 'b', captain: 'c', at: 'captain', dir: 'chunk', until: 1000, want: 0,
      chunk: { batch: 'b', captain: 'c', base: 'a'.repeat(40), places: 1, tries: 1, envelopes: [] }, seats: [], running: {}, done: [] } as CarryBook;
    let end: unknown = { batch: 'b', branch: 'grid/b', head: 'unknown' }, calls = 0, working: readonly string[] = [];
    const p = { root, now: () => 2000, look: () => ({ out: [], keep: [], without: [], ended: true, end, quiet: 0 }),
      put: () => true, back: async () => {}, working: (hosts: readonly string[]) => { working = hosts; }, save: () => {},
      keepGathered: () => { calls++; return { ok: true as const }; } } as unknown as CarryPorts;
    await carryOnce(book, p);
    expect([book.gatherPending, book.over, calls, working]).toEqual([true, undefined, 0, ['captain']]);
    expect(carryingIsOver(book, p)).toBe(false);
    end = { batch: 'b', branch: null, head: null };
    await carryOnce(book, p);
    expect([book.gatherPending, book.over, calls]).toEqual([undefined, 'the captain has ended', 0]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
