import { expect, test } from 'bun:test';
import { missingFirst } from './stage-share.js';

test('finds orders absent from read boards and keeps patterns to search ahead', () => {
  expect(missingFirst({ cells: ['HERE', 'AWAY', 'NIGHT-*'], share: 1 }, ['HERE', 'NIGHT-1'])).toEqual(['AWAY', 'NIGHT-*']);
  expect(missingFirst(undefined, [])).toEqual([]);
});
