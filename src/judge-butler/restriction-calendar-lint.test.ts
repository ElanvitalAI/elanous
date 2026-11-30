import { expect, test } from 'bun:test';
import { lintRestrictions } from '../kit/restriction-policy/restriction-policy.js';

const base = { id: 'date-check', issuer: 'OP', reason: 'test', scope: 'cell:C1' };
const LEAP_UTC = '2028-02-29T12:00:00Z';
const LEAP_KST = '2028-02-29T12:00:00+09:00';
const INVALID_CALENDAR_DATES = ['2027-02-29T12:00:00Z', '2030-04-31T12:00:00+09:00'] as const;

test('restriction scope lint matches supported policy scopes', () => {
  for (const scope of ['cell:C1', 'hand:*']) {
    expect(lintRestrictions([{ ...base, scope, expires: LEAP_UTC }])).toEqual([]);
  }
  for (const scope of ['all', 'cell:', 'hand:HAND 01']) {
    expect(lintRestrictions([{ ...base, scope, expires: LEAP_UTC }]).some(issue => issue.field === 'scope')).toBe(true);
  }
});

test('restriction expiry lint rejects normalized invalid dates and accepts leap days', () => {
  for (const ts of INVALID_CALENDAR_DATES) {
    expect(lintRestrictions([{ ...base, expires: ts }]).some(issue => issue.field === 'expires')).toBe(true);
  }
  expect(lintRestrictions([{ ...base, expires: LEAP_KST }])).toEqual([]);
});
