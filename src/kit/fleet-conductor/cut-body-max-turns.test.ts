import { expect, test } from 'bun:test';
import { cutOf } from './cut-body.js';

test('max-turns end records retain the existing turn or time limit category', () => {
  expect(cutOf('max-turns')).toBe('turn or time limit');
  expect(cutOf('wallclock-cap')).toBe('turn or time limit');
  expect(cutOf('max turns')).toBe('turn or time limit');
});
