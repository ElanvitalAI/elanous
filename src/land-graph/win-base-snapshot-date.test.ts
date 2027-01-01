import { expect, test } from 'bun:test';
import { baseSnapshot } from './win-scenario-prlctl-transport.js';

test('snapshot dates require a valid explicit timezone and normalize to UTC', () => {
  const lookup = (date: unknown) => baseSnapshot(
    () => ({ status: 0, stdout: JSON.stringify({ 'snapshot-1': { name: 'base', date } }) }),
    'vm', 'base',
  );
  expect(lookup('2026-12-22T09:30:00+09:00')).toEqual({ id: 'snapshot-1', date: '2026-12-22T00:30:00.000Z' });
  expect(lookup('2026-12-22T00:30:00Z')).toEqual({ id: 'snapshot-1', date: '2026-12-22T00:30:00.000Z' });
  expect(lookup('2026-12-22T00:30:00')).toEqual({ id: 'snapshot-1' });
  expect(lookup('not a date')).toEqual({ id: 'snapshot-1' });
  expect(lookup('')).toEqual({ id: 'snapshot-1' });
  expect(lookup(null)).toEqual({ id: 'snapshot-1' });
});
