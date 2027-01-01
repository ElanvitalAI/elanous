import { expect, test } from 'bun:test';
import { laterChoices } from './notice-later';

test('phone-local choices follow the phone zone across hosts', () => {
  const previous = process.env.TZ;
  try {
    process.env.TZ = 'Asia/Seoul';
    expect(laterChoices(Date.parse('2026-12-28T07:00:00Z')).map(choice => new Date(choice.until).toISOString())).toEqual([
      '2026-12-28T08:00:00.000Z', '2026-12-28T11:00:00.000Z', '2026-12-28T23:00:00.000Z',
    ]);
    process.env.TZ = 'America/New_York';
    expect(laterChoices(Date.parse('2026-12-28T21:00:00Z')).map(choice => new Date(choice.until).toISOString())).toEqual([
      '2026-12-28T22:00:00.000Z', '2026-12-29T01:00:00.000Z', '2026-12-29T13:00:00.000Z',
    ]);
  } finally {
    if (previous === undefined) delete process.env.TZ; else process.env.TZ = previous;
  }
});

test('local choices exclude the evening after 20:00 and times at or beyond expiry', () => {
  const now = new Date(2026, 11, 28, 16, 0).getTime();
  const six = new Date(2026, 11, 28, 18, 0).getTime();
  expect(laterChoices(now, six).map(choice => choice.until)).toEqual([new Date(2026, 11, 28, 17, 0).getTime()]);
  const night = new Date(2026, 11, 28, 20, 0).getTime();
  expect(laterChoices(night).map(choice => choice.label)).toEqual(['In one hour', 'Tomorrow at 8:00']);
  expect(laterChoices(now, new Date(2026, 11, 28, 17, 0).getTime())).toEqual([]);
});
