import { expect, test } from 'bun:test';
import { refusalRows } from './index.js';

test('audit includes legacy refusals and red hand verdicts while preserving raw decisions', () => {
  const at = '2026-12-22T00:30:00.000Z';
  const decision = { at, event: 'decision', action: 'refuse', pr: 1, head: 'a', cls: 'conflict', why: 'conflict' };
  const train = [
    { at, event: 'train.parked', pr: 3, head: 'c', why: 'parked' },
    { at, event: 'train.hand-verdict', pr: 4, head: 'd', verdict: 'red' },
    { at, event: 'train.hand-verdict', pr: 5, head: 'e', verdict: 'green' },
  ];
  const ledger = [decision, { ...decision }, { ...decision, action: 'skip', cls: 'other', why: 'other' },
    { at, event: 'refused', pr: 2, head: 'b', cls: 'legacy', why: 'legacy' }];
  const rows = refusalRows(train, ledger, Date.parse('2026-12-22T00:00:00Z'), Date.parse('2026-12-22T01:00:00Z'));
  expect(rows.map(r => [r.pr, r.cls, r.text])).toEqual([
    [3, null, 'parked'], [4, null, 'red'], [1, 'conflict', 'conflict'], [1, 'conflict', 'conflict'], [1, 'other', 'other'], [2, 'legacy', 'legacy'],
  ]);
});
