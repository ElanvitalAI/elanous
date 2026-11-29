import { describe, expect, test } from 'bun:test';
import { nextGoalDriveClockAt } from './goal-drive-clock.js';

const at = (s: string) => Date.parse(s);

describe('goal drive wall clock (calculation only)', () => {
  test.each([
    ['2026-11-25T09:12:59.999+09:00', '2026-11-25T09:13:00+09:00'],
    ['2026-11-25T09:13:00+09:00', '2026-11-25T09:43:00+09:00'],
    ['2026-11-25T09:43:00+09:00', '2026-11-25T10:13:00+09:00'],
    ['2026-11-25T23:59:59+09:00', '2026-11-26T00:13:00+09:00'],
  ])('KST %s → %s', (now, expected) => {
    expect(nextGoalDriveClockAt(at(now), 'Asia/Seoul')).toBe(at(expected));
  });
  test('DST spring-forward skips nonexistent local minutes', () => {
    expect(nextGoalDriveClockAt(at('2026-03-08T01:43:00-05:00'), 'America/New_York'))
      .toBe(at('2026-03-08T03:13:00-04:00'));
  });
  test('DST fall-back returns the next real repeated-hour minute', () => {
    expect(nextGoalDriveClockAt(at('2026-11-01T01:43:00-04:00'), 'America/New_York'))
      .toBe(at('2026-11-01T01:13:00-05:00'));
  });
  test('invalid time or zone fails closed', () => {
    expect(() => nextGoalDriveClockAt(NaN, 'Asia/Seoul')).toThrow(RangeError);
    expect(() => nextGoalDriveClockAt(0, 'not/a-zone')).toThrow(RangeError);
  });
});
