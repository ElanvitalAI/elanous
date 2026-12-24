import { expect, test } from 'bun:test';
import { evaluatePaperRule } from './trade-mandate.js';

const rule = { symbol: 'abc', side: 'buy', when: 'at-or-below', price: 100, quantity: 2 };
const event = { id: 'event', symbol: 'ABC', price: 100 };

test('personal paper rule reports the hypothetical order at the boundary and skips nonmatches', () => {
  expect(evaluatePaperRule(rule, event)).toEqual({ matched: true, order: { eventId: 'event', symbol: 'ABC', side: 'buy', quantity: 2, assumedPrice: 100, hypotheticalNotional: 200, status: 'hypothetical' } });
  expect(evaluatePaperRule(rule, { ...event, price: 101 })).toEqual({ matched: false, order: null });
  expect(evaluatePaperRule({ ...rule, side: 'sell', when: 'at-or-above' }, { ...event, price: 110 })).toEqual({ matched: true, order: { eventId: 'event', symbol: 'ABC', side: 'sell', quantity: 2, assumedPrice: 110, hypotheticalNotional: 220, status: 'hypothetical' } });
  expect(evaluatePaperRule(rule, { ...event, symbol: 'OTHER' })).toEqual({ matched: false, order: null });
});

test('paper rule refuses missing, unknown and nonfinite data instead of guessing', () => {
  for (const bad of [null, { ...event, id: '' }, { ...event, price: 0 }, { ...event, price: NaN }, { ...event, price: Infinity }])
    expect(() => evaluatePaperRule(rule, bad)).toThrow();
  for (const bad of [{ ...rule, side: 'unknown' }, { ...rule, when: 'unknown' }, { ...rule, quantity: 0 }, { ...rule, quantity: 1.5 }, { ...rule, price: 0 }])
    expect(() => evaluatePaperRule(bad, event)).toThrow();
});
