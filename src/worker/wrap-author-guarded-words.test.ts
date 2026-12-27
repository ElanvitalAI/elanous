import { expect, test } from 'bun:test';
import { guarded, guardedWords } from './wrap-author.js';

test('shared guard exposes each actual word without changing the human-only decision', () => {
  expect(guardedWords('DELETE customers, delete 고객 and billing.')).toEqual(['delete', 'customers', '고객', 'billing']);
  expect(guarded('DELETE customers, delete 고객 and billing.')).toBe(true);
  expect(guardedWords('deleting and customerish')).toEqual([]);
  expect(guarded('deleting and customerish')).toBe(false);
  expect(guardedWords('ordinary\n## CONTRACT\ndelete')).toEqual([]);
  expect(guardedWords('ordinary\nRules (read AGENTS.md\ndelete')).toEqual([]);
  expect(guardedWords('')).toEqual([]);
});
