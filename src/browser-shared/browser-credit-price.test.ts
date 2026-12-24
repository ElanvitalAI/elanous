import { test, expect } from 'bun:test';
import { creditPrice } from './browser-credit-price.js';
import policy from '../../graphs/policies/desktop-browser-policy.js';
const words = (policy as unknown as { page_wait: { credit_press_words: string[] } }).page_wait.credit_press_words;

test('reads only page-written credit amounts, including balance beside a button', () => {
  expect(creditPrice('Generate', '25 credits · Balance: 75 credits', words)).toEqual({ price: '25 credits', remaining: '75 credits', previouslyPressed: false });
  expect(creditPrice('생성 30 크레딧', '잔여: 100 크레딧', words)).toMatchObject({ price: '30 크레딧', remaining: '100 크레딧' });
  expect(creditPrice('Generate (25)', 'credits', words)?.price).toBe('25');
  expect(creditPrice('Generate 25 credits', '75 left', words)?.remaining).toBe('75');
  expect(creditPrice('Generate 25 credits', 'Credits left: 75', words)?.remaining).toBe('75');
  expect(creditPrice('Spend 1,250 points', '', words)?.price).toBe('1,250 points');
});
test('does not invent a price from a balance, a 3D label, or a word containing a unit', () => {
  expect(creditPrice('Generate 3D', 'Credits · Balance: 75 credits', words)?.price).toBeUndefined();
  expect(creditPrice('Spend credits', '', words)?.price).toBeUndefined();
  expect(creditPrice('View endpoints', '', words)).toBeUndefined();
  expect(creditPrice('Generate 25 credits', '', [])).toBeUndefined();
});

test('two different amounts in one place show no price; the button or one repeated amount still does', () => {
  expect(creditPrice('Generate', 'Standard 20 credits / High 35 credits', words)).toMatchObject({ price: undefined });
  expect(creditPrice('Generate', '20 credits / 20 credits', words)?.price).toBe('20 credits');
  expect(creditPrice('Generate 35 credits', 'Standard 20 credits / High 35 credits', words)?.price).toBe('35 credits');
  expect(creditPrice('Generate 35', 'Standard 20 credits / High 35 credits', words)?.price).toBe('35 credits');
  expect(creditPrice('Generate', '10-20 credits', words)?.price).toBe('10-20 credits');
});
test('a price written right against the button is still read', () => {
  expect(creditPrice('Generate', '25 creditsGenerate', words)?.price).toBe('25 credits');
});
test('words around a button count only with an amount', () => {
  expect(creditPrice('Save', 'Earn points with every token', words)).toBeUndefined();
  expect(creditPrice('Save', '포인트 안내', words)).toBeUndefined();
  expect(creditPrice('Generate', '25 credits', words)?.price).toBe('25 credits');
});
