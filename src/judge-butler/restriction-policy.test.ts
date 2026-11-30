import { describe, expect, test } from 'bun:test';
import { isRestrictionActive, lintRestrictions } from '../kit/restriction-policy/restriction-policy.js';

const FUTURE_TS = '2030-01-01T00:00:00Z';
const DATE_ONLY = '2030-01-01';
const restriction = { id: 'r1', issuer: 'OP', reason: 'test', scope: 'CELL-1', expires: FUTURE_TS };

describe('restriction policy primitives', () => {
  test('accepts an empty policy and a complete restriction', () => {
    expect(lintRestrictions([])).toEqual([]);
    expect(lintRestrictions([restriction])).toEqual([]);
  });
  test('rejects missing expiry, invalid timezone and duplicate ids', () => {
    expect(lintRestrictions([{ ...restriction, expires: undefined }]).some(i => i.field === 'expires')).toBe(true);
    expect(lintRestrictions([{ ...restriction, expires: DATE_ONLY }]).some(i => i.field === 'expires')).toBe(true);
    expect(lintRestrictions([restriction, restriction]).some(i => i.field === 'id')).toBe(true);
    expect(lintRestrictions([restriction, { ...restriction, id: ' R1 ' }]).some(i => i.field === 'id')).toBe(true);
    expect(lintRestrictions(null)[0]?.field).toBe('restrictions');
  });
  test('expires precisely at the expiry instant using an injected clock', () => {
    const expiry = Date.parse(restriction.expires);
    expect(isRestrictionActive(restriction, expiry - 1)).toBe(true);
    expect(isRestrictionActive(restriction, expiry)).toBe(false);
    expect(isRestrictionActive(restriction, expiry + 1)).toBe(false);
    expect(() => isRestrictionActive({ ...restriction, expires: 'invalid' }, expiry)).toThrow();
  });
});
