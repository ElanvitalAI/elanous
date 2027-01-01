import { expect, test } from 'bun:test';
import { recordWork } from './facts';

test('keeps the last ten completed jobs in order without changing the previous list', () => {
  const before = [{ task: 'first', answer: '0' }];
  let facts = recordWork(before, 'second', '42');
  expect(before).toEqual([{ task: 'first', answer: '0' }]);
  for (let i = 0; i < 9; i++) facts = recordWork(facts, `job ${i}`, `${i}`);
  expect(facts.length).toBe(10);
  expect(facts[0]).toEqual({ task: 'second', answer: '42' });
  expect(facts[9]).toEqual({ task: 'job 8', answer: '8' });
});

test('a correction replaces the earlier answer and invalid or oversized answers are not saved', () => {
  const first = recordWork([], 'price', '129');
  expect(recordWork(first, 'price', '130')).toEqual([{ task: 'price', answer: '130' }]);
  expect(recordWork(first, 'price', '')).toEqual(first);
  expect(recordWork(first, 'other', 'x'.repeat(4001))).toEqual(first);
});
