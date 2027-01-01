import { expect, test } from 'bun:test';
import { countBookkeeping, type BookkeepingRow } from './bookkeeping.js';
const row = (cell: string, cause: BookkeepingRow['reasons'][number]['cause'], accepted = true, complete = true): BookkeepingRow => ({ cell, accepted, complete, reasons: [{ cause, why: cause }] });
test('only accepted cells with complete, exclusively bookkeeping reasons count once', () => {
  expect(countBookkeeping([row('A', 'number'), row('B', 'follow-up'), row('C', 'address'), row('C', 'number'), row('D', 'address'), row('D', 'other'), row('E', 'address', false), row('F', 'number', true, false)]))
    .toEqual({ total: 3, causes: { number: ['A', 'C'], 'follow-up': ['B'], address: ['C'] } });
});
