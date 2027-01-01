import { expect, test } from 'bun:test';
import { parseCalendar } from './calendar-port.js';

const range = ['2026-12-28T00:00:00.000Z', '2026-12-30T00:00:00.000Z'] as const;

test('reads TZID in Seoul and shows the same instant as 11:00 in Sydney summer', () => {
  const ics = `BEGIN:VCALENDAR\nX-WR-TIMEZONE:Asia/Seoul\nBEGIN:VEVENT\nUID:tz\nDTSTART;TZID=Asia/Seoul:20261228T090000\nDTEND;TZID=Asia/Seoul:20261228T100000\nSUMMARY:Team sync\nEND:VEVENT\nEND:VCALENDAR`;
  const seoul = parseCalendar(ics, ...range, 'Asia/Seoul');
  const sydney = parseCalendar(ics, ...range, 'Australia/Sydney');
  expect(seoul.ok && seoul.events[0]?.start).toBe('2026-12-28T00:00:00.000Z');
  expect(sydney.ok && new Intl.DateTimeFormat('en-AU', { timeZone: 'Australia/Sydney', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(sydney.events[0]!.start))).toBe('11:00');
});

test('expands a weekly series and applies a moved exception and all-day exclusion from clashes', () => {
  const ics = `BEGIN:VCALENDAR\nX-WR-TIMEZONE:Asia/Seoul\nBEGIN:VEVENT\nUID:weekly\nDTSTART;TZID=Asia/Seoul:20261005T090000\nDTEND;TZID=Asia/Seoul:20261005T100000\nRRULE:FREQ=WEEKLY;BYDAY=MO;UNTIL=20270131T000000Z\nSUMMARY:Weekly\nEND:VEVENT\nBEGIN:VEVENT\nUID:weekly\nRECURRENCE-ID;TZID=Asia/Seoul:20261228T090000\nDTSTART;TZID=Asia/Seoul:20261229T110000\nDTEND;TZID=Asia/Seoul:20261229T120000\nSUMMARY:Moved\nEND:VEVENT\nBEGIN:VEVENT\nUID:all-day\nDTSTART;VALUE=DATE:20261228\nDTEND;VALUE=DATE:20261229\nSUMMARY:Holiday\nEND:VEVENT\nBEGIN:VEVENT\nUID:overlap-a\nDTSTART;TZID=Asia/Seoul:20261228T100000\nDTEND;TZID=Asia/Seoul:20261228T110000\nSUMMARY:A\nEND:VEVENT\nBEGIN:VEVENT\nUID:overlap-b\nDTSTART;TZID=Asia/Seoul:20261228T103000\nDTEND;TZID=Asia/Seoul:20261228T113000\nSUMMARY:B\nEND:VEVENT\nEND:VCALENDAR`;
  const result = parseCalendar(ics, ...range, 'Asia/Seoul');
  expect(result.ok).toBe(true);
  if (!result.ok) return;
  expect(result.events.map((event) => event.title)).toEqual(['Holiday', 'A', 'B', 'Moved']);
  expect(result.events.find((event) => event.title === 'Holiday')?.wholeDay).toBe(true);
  expect(result.clashes).toEqual([{ time: '10:30', titles: ['A', 'B'] }]);
  expect(result.free.some((slot) => slot.start === '09:00' && slot.end === '10:00')).toBe(true);
});

test('unreadable recurrence stays visible at its first date and explains the gap', () => {
  const ics = `BEGIN:VCALENDAR\nBEGIN:VEVENT\nUID:unknown\nDTSTART:20261228T090000Z\nDTEND:20261228T100000Z\nRRULE:FREQ=HOURLY;BYMINUTE=0\nSUMMARY:Unknown rule\nEND:VEVENT\nEND:VCALENDAR`;
  const result = parseCalendar(ics, ...range, 'America/New_York');
  expect(result.ok && result.events[0]?.title).toBe('Unknown rule');
  expect(result.ok && result.notice).toBe('Some repeating events could not be read. Only their first date is shown.');
});

const day = { from: '2026-12-28T00:00:00+09:00', to: '2026-12-29T00:00:00+09:00' };
const calendar = (...events: string[]) => ['BEGIN:VCALENDAR', 'X-WR-TIMEZONE:Asia/Seoul', ...events, 'END:VCALENDAR'].join('\r\n');
const event = (id: string, ...lines: string[]) => ['BEGIN:VEVENT', `UID:${id}`, `SUMMARY:${id}\\, talk`, ...lines, 'END:VEVENT'].join('\r\n');
const titlesOf = (body: string) => { const read = parseCalendar(body, day.from, day.to, 'Asia/Seoul'); return read.ok ? read.events.map((one) => one.title) : read.reason; };

test('a week that begins on Sunday, one still running and a holiday of several days are on the card; the comma in a title is a comma', () => {
  expect(titlesOf(calendar(
    event('weekly', 'DTSTART;TZID=Asia/Seoul:20240101T090000', 'DTEND;TZID=Asia/Seoul:20240101T100000', 'RRULE:FREQ=WEEKLY;WKST=SU;BYDAY=MO'),
    event('night', 'DTSTART;TZID=Asia/Seoul:20261227T230000', 'DTEND;TZID=Asia/Seoul:20261228T010000'),
    event('holiday', 'DTSTART;VALUE=DATE:20261226', 'DTEND;VALUE=DATE:20261230'),
    event('over', 'DTSTART;VALUE=DATE:20261226', 'DTEND;VALUE=DATE:20261228'),
  )).toString()).toBe('holiday, talk,night, talk,weekly, talk');
});

test('a counted series ends at its number, also when most of it lies years back', () => {
  const daily = (count: number) => calendar(event('daily', 'DTSTART;TZID=Asia/Seoul:20261201T090000', 'DTEND;TZID=Asia/Seoul:20261201T093000', `RRULE:FREQ=DAILY;COUNT=${count}`));
  expect(titlesOf(daily(27))).toEqual([]); // 출처: #59939 the 27th is 27 December
  expect(titlesOf(daily(28))).toEqual(['daily, talk']);
});

test('a work calendar of years is read without holding the program', () => {
  const rows = Array.from({ length: 6000 }, (_, i) => i % 20 // 출처: #59939 the first version stood still for over 100 seconds
    ? event(`once-${i}`, `DTSTART:2023${String(1 + i % 12).padStart(2, '0')}15T010000Z`, `DTEND:2023${String(1 + i % 12).padStart(2, '0')}15T020000Z`)
    : event(`series-${i}`, 'DTSTART;TZID=Asia/Seoul:20180101T090000', 'DTEND;TZID=Asia/Seoul:20180101T100000', 'RRULE:FREQ=WEEKLY;BYDAY=MO,WE'));
  const started = performance.now();
  expect(titlesOf(calendar(...rows))).toHaveLength(300);
  expect(performance.now() - started).toBeLessThan(15_000); // 출처: #59939 some 1 s on a quiet computer
});

test('extracts safe joinUrl and mapUrl from meeting events and ignores unsafe URLs', () => {
  const ics = [
    'BEGIN:VCALENDAR',
    'X-WR-TIMEZONE:Asia/Seoul',
    'BEGIN:VEVENT',
    'UID:meet-1',
    'DTSTART;TZID=Asia/Seoul:20261228T090000',
    'DTEND;TZID=Asia/Seoul:20261228T100000',
    'SUMMARY:Product Review',
    'LOCATION:12 Main Street, Seoul',
    'X-GOOGLE-CONFERENCE:https://meet.google.com/abc-defg-hij',
    'END:VEVENT',
    'BEGIN:VEVENT',
    'UID:meet-2',
    'DTSTART;TZID=Asia/Seoul:20261228T110000',
    'DTEND;TZID=Asia/Seoul:20261228T120000',
    'SUMMARY:Bad Link',
    'LOCATION:https://zoom.us/j/123456',
    'URL:javascript:alert(1)',
    'END:VEVENT',
    'END:VCALENDAR',
  ].join('\r\n');
  const read = parseCalendar(ics, day.from, day.to, 'Asia/Seoul');
  expect(read.ok).toBe(true);
  if (!read.ok) return;
  expect(read.events[0]?.joinUrl).toBe('https://meet.google.com/abc-defg-hij');
  expect(read.events[0]?.mapUrl).toBe('https://maps.apple.com/?q=12%20Main%20Street%2C%20Seoul');
  expect(read.events[1]?.joinUrl).toBe('https://zoom.us/j/123456');
  expect(read.events[1]?.mapUrl).toBeUndefined();
});
