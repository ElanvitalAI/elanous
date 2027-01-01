import { expect, test } from 'bun:test';
import { splitParts } from './split-parts.js';

test('empty jobs retain one unique part per PC', () => {
  const parts = splitParts([], ['b', 'a']);
  expect(parts.map(p => [p.pc, p.items, p.weight])).toEqual([['a', [], 0], ['b', [], 0]]);
  expect(new Set(parts.map(p => p.id)).size).toBe(2);
});

test('invalid inputs are rejected rather than silently lost', () => {
  expect(() => splitParts([], [])).toThrow();
  expect(() => splitParts([], ['a', 'a'])).toThrow();
  expect(() => splitParts([{ id: 'x', file: 'f', weight: NaN }], ['a'])).toThrow();
  expect(() => splitParts([{ id: 'x', file: 'f', weight: -1 }], ['a'])).toThrow();
  expect(() => splitParts([{ id: 'x', file: 'f', weight: 1 }, { id: 'x', file: 'g', weight: 1 }], ['a'])).toThrow();
});

test('content changes change part IDs', () => {
  const first = splitParts([{ id: 'x', file: 'f', weight: 1 }], ['a']);
  const second = splitParts([{ id: 'x', file: 'f', weight: 2 }], ['a']);
  expect(first[0]!.id).not.toBe(second[0]!.id);
});

test('keeps same-file items together and stays deterministic across input orders', () => {
  const items = [
    { id: 's1', file: 'book-a', weight: 5 },
    { id: 's2', file: 'book-a', weight: 4 },
    { id: 's3', file: 'book-b', weight: 6 },
    { id: 's4', file: 'book-c', weight: 3 },
  ];
  const forward = splitParts(items, ['pc-3', 'pc-1', 'pc-2']);
  const reversed = splitParts([...items].reverse(), ['pc-2', 'pc-1', 'pc-3']);
  expect(forward).toEqual(reversed);
  const bookAOwners = new Set(forward.filter(p => p.items.some(i => i.file === 'book-a')).map(p => p.pc));
  expect(bookAOwners.size).toBe(1);
});

test('handles 120 workbooks across three PCs with balanced weights and exact coverage', () => {
  const items = Array.from({ length: 120 }, (_, i) => ({
    id: `wb-${i}`,
    file: `workbook-${i}.xlsx`,
    weight: 1 + (i * 19) % 31,
  }));
  const parts = splitParts(items, ['pc-c', 'pc-a', 'pc-b']);
  expect(parts.map(p => p.pc)).toEqual(['pc-a', 'pc-b', 'pc-c']);
  const assigned = parts.flatMap(p => p.items.map(i => i.id)).sort();
  expect(assigned).toEqual(items.map(i => i.id).sort());
  const weights = parts.map(p => p.weight);
  expect(Math.max(...weights) - Math.min(...weights)).toBeLessThanOrEqual(31);
});
