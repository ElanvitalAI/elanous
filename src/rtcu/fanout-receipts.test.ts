import { expect, test } from 'bun:test';
import { fanoutCard } from './fanout-receipts.js';

test('five requested devices need five receipts', () => {
  const got = ['one', 'two', 'three', 'four', 'five'].map(device => ({ device, status: 'done' as const, run: 'run-1', at: '2026-01-01T00:00:00Z' }));
  expect(fanoutCard(['one', 'two', 'three', 'four', 'five'], got)).toEqual({ status: 'done', line: '5/5 devices completed.', rows: got });
  expect(fanoutCard(['one', 'two', 'three', 'four', 'five'], got.slice(0, 4))).toEqual({
    status: 'failed', line: '4/5 devices completed. Attention: five: no-answer.', rows: [...got.slice(0, 4), { device: 'five', status: 'no-answer', run: '', at: '' }],
  });
});

test('human, failures, empty selection and duplicate receipts never become done', () => {
  expect(fanoutCard(['one'], [{ device: 'one', status: 'needs-human', run: 'r', at: 't' }]).status).toBe('needs-human');
  expect(fanoutCard(['one'], [{ device: 'one', status: 'failed', run: 'r', at: 't' }]).status).toBe('failed');
  expect(fanoutCard([], []).line).toBe('0/0 devices completed. No devices selected.');
  expect(fanoutCard(['one'], [{ device: 'one', status: 'done', run: 'r', at: 't' }, { device: 'one', status: 'failed', run: 'r', at: 't' }]).status).toBe('failed');
});
