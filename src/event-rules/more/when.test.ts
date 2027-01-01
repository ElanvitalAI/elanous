import { expect, test } from 'bun:test';
import { checkWhen, evaluateWhen } from './when.js';

const condition = checkWhen({ days: [1], time: { start: '22:00', end: '06:00' }, comparisons: [{ field: 'total', op: 'more', value: '100,000' }] });
const check = (time: string, total?: string) => evaluateWhen(condition, Date.parse(time), 'UTC', total === undefined ? {} : { total });

test('overnight window, day, time and comparisons all hold', () => {
  expect(check('2026-01-05T22:00:00Z', '100,001')).toEqual({ holds: true });
  expect(check('2026-01-06T05:59:00Z', '100001')).toEqual({ holds: true });
  expect(check('2026-01-06T22:00:00Z', '100001')).toEqual({ holds: false, reason: 'day' });
  expect(check('2026-01-05T21:59:00Z', '100001')).toEqual({ holds: false, reason: 'time' });
  expect(check('2026-01-05T22:00:00Z', '999')).toEqual({ holds: false, reason: 'comparison', comparison: 0 });
  expect(check('2026-01-05T22:00:00Z')).toEqual({ holds: false, reason: 'comparison', comparison: 0 });
  expect(check('2026-01-05T22:00:00Z', 'not a number')).toEqual({ holds: false, reason: 'comparison', comparison: 0 });
  expect(check('2026-01-06T06:00:00Z', '100001')).toEqual({ holds: false, reason: 'time' });
});

test('missing values do not satisfy is-not and invalid conditions are rejected', () => {
  const rule = checkWhen({ comparisons: [{ field: 'x', op: 'is-not', value: 'yes' }] });
  expect(evaluateWhen(rule, Date.now(), 'UTC', {})).toEqual({ holds: false, reason: 'comparison', comparison: 0 });
  expect(() => checkWhen({ comparisons: Array(4).fill({ field: 'x', op: 'is', value: 'x' }) })).toThrow();
  expect(() => checkWhen({ time: { start: '25:00', end: '06:00' } })).toThrow();
});

import { describe } from 'bun:test';
import { whenFailure } from './when.js';
import { checkMore, readMore } from './late.js';

describe('when', () => {
  const when = checkWhen({ zone: 'UTC', days: [1], from: '22:00', to: '06:00', comparisons: [{ field: 'total', op: 'more', value: '100000' }] });
  const at = (s: string) => Date.parse(s);
  test('uses the start day for both sides of midnight', () => {
    expect(whenFailure(when, at('2026-01-05T23:00:00Z'), { total: '100,001' })).toBeNull();
    expect(whenFailure(when, at('2026-01-06T05:59:00Z'), { total: '100001' })).toBeNull();
    expect(whenFailure(when, at('2026-01-07T01:00:00Z'), { total: '100001' })).toBe('day');
    expect(whenFailure(when, at('2026-01-05T21:59:00Z'), { total: '100001' })).toBe('time');
  });
  test('missing, small, and unreadable values fail closed', () => {
    for (const fields of [{}, { total: '100000' }, { total: '12,34' }, { total: 'Infinity' }] as Record<string, string>[]) {
      expect(whenFailure(when, at('2026-01-05T23:00:00Z'), fields)).toBe('value');
    }
  });
  // source: #64462
  test('stored settings preserve conditions and legacy compatibility', () => {
    const value = { late: 10, when: { zone: 'UTC', days: [1] } };
    expect(checkMore(value, 60)).toEqual(value);
    expect(readMore(JSON.stringify({ ...value, future: true }))).toEqual(value);
    expect(readMore('not-json')).toEqual({});
    expect(readMore(undefined)).toEqual({});
    expect(() => readMore('{"when":{"zone":"bad zone"}}')).toThrow('Invalid stored rule settings');
    expect(() => checkMore({ when: { zone: 'bad zone' } }, 60)).toThrow();
  });
  test('rejects invalid conditions', () => {
    expect(() => checkWhen({ zone: 'not/a-zone' })).toThrow();
    expect(() => checkWhen({ zone: 'UTC', from: '22:00' })).toThrow();
    expect(() => checkWhen({ zone: 'UTC', extra: true })).toThrow();
  });
});
