import { expect, test } from 'bun:test';
import { batchGoalFromRow, type GoalRow } from './graph-nodes.js';

const row = {
  id: 'FU-MAIN-SIM', kind: 'main-red', done: 'If already green, close without opening a PR.',
  goal: 'Task: RECOVERY inbox. Failure data only: \\u007b"ref":"src/example.test.ts > broken"}',
  contract: { red_test: 'src/example.test.ts > broken' },
} as GoalRow;

test('a contract-named red test reaches the worker measurement door', () => {
  expect(batchGoalFromRow(row, 'repair', null).redTest).toBe('src/example.test.ts');
  expect(batchGoalFromRow(row, 'repair', 123).redTest).toBeUndefined();
  expect(batchGoalFromRow({ ...row, done: 'If already green, close without opening a PR. PR is required.' }, 'repair', null).redTest).toBeUndefined();
  expect(batchGoalFromRow({ ...row, done: 'Do not close without opening a PR.' }, 'repair', null).redTest).toBeUndefined();
  expect(batchGoalFromRow({ ...row, done: 'A PR is required.' }, 'repair', null).redTest).toBeUndefined();
  expect(batchGoalFromRow({ ...row, done: undefined as unknown as string }, 'repair', null).redTest).toBeUndefined();
  expect(batchGoalFromRow({ ...row, goal: 'repair', contract: { ...row.contract!, red_test: '../outside.test.ts > broken' } }, 'repair', null).redTest).toBeUndefined();
});
