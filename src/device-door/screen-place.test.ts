import { expect, test } from 'bun:test';
import { screenPlace } from './screen-place.js';
import type { WorkItem } from './wire.js';

const items: WorkItem[] = [
  { i: 'picture', name: 'picture', s: 'done', result: { kind: 'poster', svg: '<svg/>' } },
  { i: 'text', name: 'text', s: 'done', result: { kind: 'line', text: 'hello' } },
  { i: 'drink', name: 'drink', say: '커피 두 잔 주세요', s: 'run' },
  { i: 'question', name: 'question', s: 'ask' },
];
test('places narrow visible items and invite when empty', () => {
  const choose = (place: 'drawings' | 'words' | 'drinks' | 'questions') => screenPlace(items, { place, may: ['see'] }).map((i) => i.i);
  expect(choose('drawings')).toEqual(['picture']);
  expect(choose('words')).toEqual(['text']);
  expect(choose('drinks')).toEqual(['drink']);
  expect(choose('questions')).toEqual(['question']);
  expect(screenPlace([], { place: 'drawings', may: ['see'] })[0]?.name).toBe('무엇이든 그려 달라고 말해 보세요');
  expect(screenPlace(items, { may: ['see'] })).toEqual(items);
  expect(screenPlace(items, { place: 'everything', may: [] })).toEqual([]);
});
