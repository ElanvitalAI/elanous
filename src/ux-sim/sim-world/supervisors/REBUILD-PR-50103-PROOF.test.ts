import { expect, test } from 'bun:test';
import { exerciseReadingClock } from './REBUILD-PR-50103-PROOF.js';

test('future facts remain usable; stale, missing, and overloaded hosts are refused across the pass', () => {
  const { first, second, skipped } = exerciseReadingClock();
  expect(first).toContain('future');
  expect(first).toContain('fresh');
  expect(first).not.toContain('stale');
  expect(first).not.toContain('missing');
  expect(first).not.toContain('busy');
  expect(second).toEqual(first);
  expect(skipped.stale).toBe('stale or missing facts');
  expect(skipped.missing).toBe('stale or missing facts');
  expect(skipped.busy).toBe('overloaded');
});
