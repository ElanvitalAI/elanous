import { expect, test } from 'bun:test';
import { signEndAfterPlanning } from './index.js';

test('the recovery time for signing is counted from the end of planning and stops before the report', () => {
  expect(signEndAfterPlanning(285, 120, { windowMs: 120, latestMs: 900 })).toBe(405);
  expect(signEndAfterPlanning(285, 120, { windowMs: 120, latestMs: 345 })).toBe(345);
  expect(signEndAfterPlanning(285, 120, { windowMs: 120, latestMs: null })).toBe(405);
  expect(signEndAfterPlanning(285, 600, undefined)).toBe(600);
});
