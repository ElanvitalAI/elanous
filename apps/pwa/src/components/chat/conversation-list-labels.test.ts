import { expect, test } from 'bun:test';
import { byDay } from './conversation-list-labels';

const now = new Date(2026, 11, 29, 14, 0).getTime();
const at = (day: number, hour: number) => new Date(2026, 11, day, hour).getTime();

test('a list of chats is told by its days: today, yesterday, earlier', () => {
  expect(byDay([at(29, 13), at(29, 0), at(28, 23), at(27, 9), at(3, 9)], (row) => row, now)?.map((day) => [day.label, day.rows.length]))
    .toEqual([['Today', 2], ['Yesterday', 1], ['Earlier', 2]]);
});

test('rows of one day need no heading; a row without a time is an earlier one', () => {
  expect(byDay([at(29, 13), at(29, 12)], (row) => row, now)).toBeNull();
  expect(byDay([at(29, 13), Number.NaN], (row) => row, now)?.map((day) => day.label)).toEqual(['Today', 'Earlier']);
});
