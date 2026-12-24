import { expect, test } from 'bun:test';
import { lagMinutes } from './install-lag.js';

test('broken timestamp lines are unavailable, not a lag measurement', () => {
  expect(lagMinutes('100\n\n200\n', 300_000)).toBeNull();
  expect(lagMinutes('100\nunknown\n', 300_000)).toBeNull();
  expect(lagMinutes('100\n 200\n', 300_000)).toBeNull();
  expect(lagMinutes('', 300_000)).toBe(0);
  expect(lagMinutes('100\n200\n', 300_000)).toBe(3);
});
