import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { carryOnce, type CarryBook, type CarryPorts } from './carry.js';

test('a broken receipt line is not skipped before captain handover', async () => {
  const root = mkdtempSync(join(tmpdir(), 'grid-rows-'));
  try {
    const book = { batch: 'b', captain: 'c', at: 'captain', dir: 'chunk', until: 1000, want: 0,
      chunk: { batch: 'b', captain: 'c', base: 'a'.repeat(40), places: 1, tries: 1, envelopes: [] }, seats: [], running: {}, done: [] } as CarryBook;
    let lines = ['{"envelope":"one","settled":"answered","words":"first"}', 'broken', '{"envelope":"two","settled":"answered","words":"second"}'];
    let saved: CarryBook | undefined;
    const p = { root, now: () => 1, look: (_h: string, _d: string, n: number) => ({ out: [], keep: [], without: [], ended: false, quiet: 0, rows: lines.slice(n) }),
      put: () => true, working: () => {}, save: (b: CarryBook) => { saved = structuredClone(b); } } as unknown as CarryPorts;
    await expect(carryOnce(book, p)).rejects.toThrow('receipt');
    expect(saved?.rowsRead).toBe(1);
    expect(saved?.rows).toEqual([{ envelope: 'one', settled: 'answered', words: 'first' }]);
    lines[1] = '{"envelope":"middle","settled":"lost"}';
    await carryOnce(book, p);
    await carryOnce(book, p);
    expect(book.rowsRead).toBe(3);
    expect(book.rows?.map(r => r.envelope)).toEqual(['one', 'middle', 'two']);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
