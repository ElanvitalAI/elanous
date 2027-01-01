import { expect, test } from 'bun:test';
import { sentenceNow } from './words-heard';

test('identifies a new sentence after a pause without splitting transcript pieces', () => {
  let now = 10000;
  const heard = sentenceNow(() => now);
  expect(heard.add('What was')).toBe('What was');
  expect(heard.started()).toBe(true);
  now += 100;
  expect(heard.add(' the price?')).toBe('What was the price?');
  expect(heard.started()).toBe(false);
  now += 1500;
  expect(heard.add('What was the price?')).toBe('What was the price?');
  expect(heard.started()).toBe(true);
  heard.answered();
  now += 700;
  expect(heard.add('Again?')).toBe('Again?');
  expect(heard.started()).toBe(true);
});
