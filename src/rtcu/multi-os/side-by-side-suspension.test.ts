import { expect, test } from 'bun:test';
import { runSideBySide } from './side-by-side.js';

test('a guest that could not be suspended blocks its waiting job but not another guest', async () => {
  const starts: string[] = [], wakes: string[] = [];
  const result = await runSideBySide([
    { guest: 'windows', label: 'first' }, { guest: 'windows', label: 'second' }, { guest: 'mac', label: 'other' },
  ], {
    fits: () => 3, stopped: () => false,
    wake: async guest => { wakes.push(guest); return true; },
    work: async job => { starts.push(job.label); return { status: 'done', why: 'finished', file: null }; },
    sleep: async guest => guest !== 'windows',
  });
  expect(starts).toEqual(['first', 'other']);
  expect(wakes).toEqual(['windows', 'mac']);
  expect(result.results.map(row => [row.status, row.why])).toEqual([
    ['needs-human', 'finished; Could not suspend guest'],
    ['needs-human', 'Previous guest could not be suspended'],
    ['done', 'finished'],
  ]);
});
