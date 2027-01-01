import { expect, test } from 'bun:test';
import { readCondition } from './condition.js';

test('accepts only measured condition fields', () => {
  expect(readCondition({ charge: 19, charging: false, locked: true })).toEqual({ charge: 19, charging: false, locked: true }); // not-policy: example battery level
  expect(readCondition({ charge: -1, charging: 'false', locked: null })).toBeUndefined(); // not-policy: invalid battery sentinel
  expect(readCondition({ charge: 101, locked: false, extra: 'ignored' })).toEqual({ locked: false }); // not-policy: out-of-range percent
  expect(readCondition(undefined)).toBeUndefined();
});
