import { expect, test } from 'bun:test';
import { quotesTheChange } from './renamed-tests.js';

test('a reader has to quote a changed line that says something', () => {
  const changed = new Set(['});', "test('on', go);", "test('burns new', () => { lamp(); });", 'expect(theLampOfTheHall).toBeLit();']), names = ['on', 'burns new'];
  expect(["+test('on', go);", "+test('burns new', () => { lamp(); });", '+expect(theLampOfTheHall).toBeLit();'].map(l => quotesTheChange(l, changed, names))).toEqual([true, true, true]);
  expect(['+});', '', "+test('another', () => { lamp(); });"].map(l => quotesTheChange(l, changed, names))).toEqual([false, false, false]);
});
