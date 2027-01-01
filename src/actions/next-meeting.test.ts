import { describe, expect, test } from 'bun:test';
import { parseCalendar } from '../connections/calendar-port.js';
import { allowlistedMeetingUrl } from '../connections/meeting-link.js';
import { extractMapUrl, readNextMeeting } from './next-meeting.js';

describe('NEXT-MEETING-AT-ONE-PRESS', () => {
  test('returns present=false when no calendar is connected', async () => {
    const res = await readNextMeeting({ lang: 'ko', connections: [] });
    expect(res).toEqual({ status: 200, body: { ok: true, present: false, said: '다음 일정이 없어요' } });
  });

  test('skips all-day events, picks earliest upcoming event, allowlists join link and builds map link', async () => {
    const now = Date.parse('2026-12-30T00:25:00.000Z'); // 09:25 KST
    const res = await readNextMeeting({
      lang: 'ko',
      now: () => now,
      timeZone: 'Asia/Seoul',
      connections: ['secretary-calendar:main'],
      readSchedule: async () => ({
        ok: true,
        events: [
          { id: 'allday', title: 'Holiday', start: '2026-12-30T00:00:00.000Z', end: '2026-12-31T00:00:00.000Z', wholeDay: true },
          { id: 'm1', title: '회의', start: '2026-12-30T01:00:00.000Z', end: '2026-12-30T01:30:00.000Z', url: 'https://zoom.us/j/12345', location: 'Blue Cafe, 12 Main St' },
          { id: 'm2', title: 'Later', start: '2026-12-30T03:00:00.000Z', end: '2026-12-30T03:30:00.000Z' },
        ],
        clashes: [],
        free: [],
      }),
    });
    expect(res.status).toBe(200);
    expect(res.body.present).toBe(true);
    expect(res.body.said).toBe('10:00 회의 · 35분 뒤');
    expect(res.body.meeting?.withinHour).toBe(true);
    expect(res.body.meeting?.buttons).toEqual([
      { kind: 'join', label: '참여', url: 'https://zoom.us/j/12345' },
      { kind: 'map', label: '지도', url: 'https://maps.apple.com/?q=Blue%20Cafe%2C%2012%20Main%20St' },
    ]);
  });

  test('one that runs stands with its buttons until it ends; one that is about to begin goes before it', async () => {
    const at = (time: string) => Date.parse(`2026-12-30T${time}:00.000Z`);
    const one = (id: string, start: string, end: string) => ({ id, title: id, start: `2026-12-30T${start}:00.000Z`, end: `2026-12-30T${end}:00.000Z`, url: 'https://zoom.us/j/1' });
    const said = async (time: string) => (await readNextMeeting({ lang: 'ko', now: () => at(time), timeZone: 'UTC', connections: ['secretary-calendar:main'],
      readSchedule: async () => ({ ok: true, clashes: [], free: [], events: [{ ...one('trip', '00:00', '23:00'), start: '2026-12-28T00:00:00.000Z' }, one('long', '01:00', '03:00'), one('open', '05:00', '05:00'), one('next', '02:30', '03:30')] }) })).body;
    expect((await said('00:59')).said).toBe('01:00 long · 1분 뒤');
    expect((await said('01:00')).said).toBe('01:00 long · 시작했어요');
    expect((await said('02:19')).meeting).toMatchObject({ title: 'long', started: true, minutesUntil: 0, withinHour: true, joinUrl: 'https://zoom.us/j/1', endAt: '2026-12-30T03:00:00.000Z' });
    expect((await said('02:20')).said).toBe('02:30 next · 10분 뒤');
    expect((await said('03:29')).said).toBe('02:30 next · 시작했어요');
    expect((await said('03:30')).said).toBe('05:00 open · 1시간 30분 뒤');
    expect((await said('05:29')).said).toBe('05:00 open · 시작했어요'); // it has no end: it stands for half an hour
    expect((await said('05:30')).present).toBe(false);
  });

  test('offers the join address extracted by the calendar port from a description', async () => {
    const ics = ['BEGIN:VCALENDAR', 'BEGIN:VEVENT', 'UID:description', 'DTSTART:20261230T020000Z', 'DTEND:20261230T030000Z', 'SUMMARY:Plan', 'DESCRIPTION:Join https://zoom.us/j/77', 'LOCATION:Room 3B', 'END:VEVENT', 'END:VCALENDAR'].join('\r\n');
    const result = await readNextMeeting({ lang: 'en', now: () => Date.parse('2026-12-30T01:30:00Z'), timeZone: 'UTC', connections: ['secretary-calendar:main'], readSchedule: async ({ from, to, timeZone }) => parseCalendar(ics, from, to, timeZone) });
    expect(result.body.meeting?.buttons.map((button) => button.kind)).toEqual(['join', 'map']);
    expect(result.body.meeting?.joinUrl).toBe('https://zoom.us/j/77');
  });

  test('validates a joinUrl supplied by a calendar connection', async () => {
    const press = (joinUrl: string) => readNextMeeting({ lang: 'en', now: () => Date.parse('2026-12-30T01:30:00Z'), timeZone: 'UTC', connections: ['secretary-calendar:main'], readSchedule: async () => ({ ok: true, clashes: [], free: [], events: [{ id: 'x', title: 'Plan', start: '2026-12-30T02:00:00Z', end: '2026-12-30T03:00:00Z', joinUrl }] }) });
    expect((await press('https://zoom.us/j/77')).body.meeting?.joinUrl).toBe('https://zoom.us/j/77');
    expect((await press('https://evil.example/meet')).body.meeting?.buttons).toEqual([]);
  });

  test('refuses non-allowlisted meeting links and URL-only locations', () => {
    expect(allowlistedMeetingUrl('https://evil.example/meet')).toBeNull();
    expect(allowlistedMeetingUrl('http://zoom.us/j/123')).toBeNull();
    expect(allowlistedMeetingUrl('https://meet.google.com/abc-defg-hij')).toBe('https://meet.google.com/abc-defg-hij');
    expect(extractMapUrl('https://evil.example/meet')).toBeNull();
    expect(extractMapUrl('Room 3B')).toBe('https://maps.apple.com/?q=Room%203B');
  });

  test('returns 502 error when calendar read fails instead of empty present=false', async () => {
    const res = await readNextMeeting({
      lang: 'en',
      connections: ['secretary-calendar:main'],
      readSchedule: async () => ({ ok: false, reason: 'unreachable' }),
    });
    expect(res.status).toBe(502);
    expect(res.body.error).toBe('unreachable');
  });

  test('one of two calendars that cannot be read is said, with a meeting and without one', async () => {
    const press = (events: { id: string; title: string; start: string; end: string }[]) => readNextMeeting({ lang: 'ko', now: () => Date.parse('2026-12-30T01:00:00.000Z'), timeZone: 'UTC', connections: ['secretary-calendar:a', 'secretary-calendar:b'],
      readSchedule: async ({ connection }) => (connection.endsWith('b') ? { ok: false, reason: 'unreachable' } : { ok: true, clashes: [], free: [], events }) });
    const one = await press([{ id: 'x', title: '회의', start: '2026-12-30T02:00:00.000Z', end: '2026-12-30T02:30:00.000Z' }]);
    expect([one.body.said, one.body.unread, one.body.meeting?.title]).toEqual(['02:00 회의 · 1시간 뒤 · 달력 1개를 읽지 못했어요', 1, '회의']);
    const none = await press([]);
    expect([none.status, none.body.said, none.body.unread, none.body.present]).toEqual([200, '다음 일정이 없어요 · 달력 1개를 읽지 못했어요', 1, false]);
  });

  test('of the text of an entry only the address of its meeting leaves the calendar', () => {
    const read = parseCalendar(['BEGIN:VCALENDAR', 'BEGIN:VEVENT', 'UID:a', 'DTSTART:20261230T020000Z', 'DTEND:20261230T030000Z', 'SUMMARY:Plan', 'URL:https://calendar.example/entry/1',
      'DESCRIPTION:The salary list is here.\\nJoin: https://zoom.us/j/77?pwd=x.\\nBring it', 'END:VEVENT', 'END:VCALENDAR'].join('\r\n'), '2026-12-30T00:00:00.000Z', '2026-12-31T00:00:00.000Z', 'UTC');
    expect(read.ok && read.events[0]?.url).toBe('https://zoom.us/j/77?pwd=x');
    expect(JSON.stringify(read)).not.toContain('salary');
    expect(JSON.stringify(read)).not.toContain('calendar.example');
  });
});
