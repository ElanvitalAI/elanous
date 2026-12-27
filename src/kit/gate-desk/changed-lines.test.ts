import { expect, test } from 'bun:test';
import { changedLinesTested } from './changed-lines.js';

const diff = '+++ a.ts\n@@ -1,0 +1,2 @@\n+first\n+second\n';
test('changed executable lines use actual lcov hits and preserve unknown', () => {
  expect(changedLinesTested(diff, ['SF:a.ts\nDA:1,0\nDA:2,2\nend_of_record\n'])).toEqual({covered: 1, total: 2, percent: 50});
  expect(changedLinesTested(diff, ['SF:a.ts\nDA:1,0\nDA:2,0\nend_of_record\n'])).toEqual({covered: 0, total: 2, percent: 0});
  expect(changedLinesTested(diff, [])).toBeNull();
  expect(changedLinesTested(diff, ['SF:other.ts\nDA:1,0\nend_of_record\n'])).toBeNull();
  expect(changedLinesTested(diff, ['SF:a.ts\nDA:broken\nend_of_record\n'])).toBeNull();
  expect(changedLinesTested('', ['SF:a.ts\nDA:1,0\nend_of_record\n'])).toBeNull();
});

test('coverage advisory routing ignores invalid or unknown observations', () => {
  const { coverageRepair } = require('./cheap-check.js') as typeof import('./cheap-check.js');
  const goals: string[] = [];
  const job = { params: { pr: '731', head: 'a'.repeat(40) } };
  const add = (goal: string) => goals.push(goal);
  coverageRepair(job, { changedLines: null }, add);
  coverageRepair(job, { changedLines: { covered: 0, total: 0, percent: 0 } }, add);
  coverageRepair(job, { changedLines: { covered: 1, total: 2, percent: 50 } }, add);
  expect(goals).toEqual([]);
  const zero = { changedLines: { covered: 0, total: 2, percent: 0 } }, whole = { selection: { tests: 3, of: 3, cut: false } };
  // written down, no goal: which tests ran is unknown · cut by its time · some reached tests left out · a part run
  coverageRepair(job, zero, add);
  coverageRepair(job, { ...zero, selection: { tests: 3, of: 3, cut: true } }, add);
  coverageRepair(job, { ...zero, selection: { tests: 3, of: 9, cut: false } }, add);
  coverageRepair({ params: { ...job.params, only: 'near a.test.ts' } }, { ...zero, ...whole }, add);
  expect(goals).toEqual([]);
  coverageRepair(job, { ...zero, ...whole }, add);
  expect(goals).toHaveLength(1);
  expect(goals[0]).toContain('PR #731');
  expect(goals[0]).toContain('changed lines tested 0%');
});
