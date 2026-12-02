import { expect, test } from 'bun:test';
import { retryBackoffMs } from './retry-backoff.js';

test('shared exponential backoff preserves both literal policies and caps', () => {
  const failures = [1, 2, 3, 4, 5, 6, 7, 1000];
  expect(failures.map(n => retryBackoffMs(n, 15_000, 240_000)))
    .toEqual([15_000, 30_000, 60_000, 120_000, 240_000, 240_000, 240_000, 240_000]);
  expect(failures.map(n => retryBackoffMs(n, 1_000, 60_000)))
    .toEqual([1_000, 2_000, 4_000, 8_000, 16_000, 32_000, 60_000, 60_000]);
});
