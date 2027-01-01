import { expect, test } from 'bun:test';
import { nextTime, validTimeSchedule } from './at-time.js';

const ms = (s: string) => Date.parse(s);
test('a one-off is a civil minute in the phone zone', () => {
  const rule = { time: '09:00', date: '2027-01-04' };
  expect(nextTime(rule, 'Asia/Seoul', ms('2027-01-03T00:00:00Z'))).toBe(ms('2027-01-04T00:00:00Z'));
  expect(nextTime(rule, 'Australia/Sydney', ms('2027-01-03T00:00:00Z'))).toBe(ms('2027-01-03T22:00:00Z'));
  expect(nextTime(rule, 'Asia/Seoul', ms('2027-01-04T00:00:00Z'))).toBeNull();
});
test('weekdays follow the current phone zone and skip weekends', () => {
  const rule = { time: '09:00', days: [1, 2, 3, 4, 5] };
  expect(nextTime(rule, 'Asia/Seoul', ms('2027-01-08T00:00:00Z'))).toBe(ms('2027-01-11T00:00:00Z'));
  expect(nextTime(rule, 'Australia/Sydney', ms('2027-01-08T00:00:00Z'))).toBe(ms('2027-01-10T22:00:00Z'));
});
test('daylight saving gaps are skipped and overlaps fire only once', () => {
  const gap = { time: '02:30', days: [0] };
  expect(nextTime(gap, 'Australia/Sydney', ms('2027-10-02T00:00:00Z'))).toBe(ms('2027-10-09T15:30:00Z'));
  const overlap = { time: '02:30', date: '2027-04-04' };
  expect(nextTime(overlap, 'Australia/Sydney', ms('2027-04-03T00:00:00Z'))).toBe(ms('2027-04-03T15:30:00Z'));
  expect(nextTime(overlap, 'Australia/Sydney', ms('2027-04-03T15:30:00Z'))).toBeNull();
});
test('rejects malformed civil times, dates and weekdays', () => {
  expect(validTimeSchedule({ time: '25:00', days: [1] })).toBe(false);
  expect(validTimeSchedule({ time: '09:00', date: '2027-02-30' })).toBe(false);
  expect(validTimeSchedule({ time: '09:00', days: [1, 1] })).toBe(false);
  expect(() => nextTime({ time: '09:00', days: [1] }, 'not-a-zone', 0)).toThrow();
});
