import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { getSecretAsync } from '../nexus/config/secrets/index.js';
import { policiesDir } from '../kit/ops-values/reader.js';
import { meetingLinkIn } from './meeting-link.js';
import type { CalendarEvent, CalendarFreeSlot, CalendarClash, ReadScheduleFn, ReadScheduleResult } from '../secretary/first-run.js';

interface CalendarPolicy { watch: { fetchTimeoutMs: number }; secretaryFirstRun: { defaultWorkingHours: string; maxCalendarChars: number } }
interface IcsProperty { name: string; params: Record<string, string>; value: string }
interface WallTime { year: number; month: number; day: number; hour: number; minute: number; second: number }
interface IcsDate { date: Date; wholeDay: boolean; wall: WallTime; key: string; zone: string }
interface RecurrenceRule {
  freq: 'DAILY' | 'WEEKLY' | 'MONTHLY' | 'YEARLY'; interval: number; count?: number; until?: Date;
  byDay: Array<{ weekday: number; ordinal?: number }>; byMonthDay: number[]; byMonth: number[]; weekStart: number;
}
interface ParsedEvent {
  index: number; uid: string; title: string; location?: string; url?: string; joinUrl?: string; mapUrl?: string; start: IcsDate; end: IcsDate; status?: string;
  recurrenceId?: IcsDate; rrule?: RecurrenceRule; recurrenceText?: string; exdates: Set<string>;
}
interface MaterializedEvent extends CalendarEvent { wholeDay?: boolean; _startMs: number; _endMs: number }

const DAY_MS = 86_400_000; // not-policy: milliseconds in a civil-day conversion.
const WEEKDAYS = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'] as const;

/** Calendar connection port. The address is resolved from the vault by its opaque connection id. */
export const readSchedule: ReadScheduleFn = async ({ connection, from, to, timeZone }) => {
  const address = await getSecretAsync(connection);
  if (!address) return { ok: false, reason: 'not-allowed' } satisfies ReadScheduleResult;
  if (/BEGIN:VCALENDAR/iu.test(address)) return parseCalendar(address, from, to, timeZone);
  const url = normalizeCalendarUrl(address);
  if (!url) return { ok: false, reason: 'not-a-calendar' } satisfies ReadScheduleResult;
  const policy = calendarPolicy();
  try {
    const body = await fetchCalendar(url, policy.watch.fetchTimeoutMs, policy.secretaryFirstRun.maxCalendarChars);
    if (body === null) return { ok: false, reason: 'unreachable' } satisfies ReadScheduleResult;
    if (body === undefined) return { ok: false, reason: 'too-large' } satisfies ReadScheduleResult;
    return parseCalendar(body, from, to, timeZone);
  } catch { return { ok: false, reason: 'unreachable' } satisfies ReadScheduleResult; }
};

/** Pure parser used by the connection port and deterministic scenes. */
export function parseCalendar(body: string, from: string, to: string, personTimeZone: string): ReadScheduleResult {
  if (!/BEGIN:VCALENDAR/iu.test(body)) return { ok: false, reason: 'not-a-calendar' };
  const lower = Date.parse(from), upper = Date.parse(to);
  if (!Number.isFinite(lower) || !Number.isFinite(upper) || upper <= lower) return { ok: false, reason: 'not-a-calendar' };
  const policy = calendarPolicy();
  const lines = unfoldIcs(body);
  const calendarTimeZone = propertyValue(lines, 'X-WR-TIMEZONE') || Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  const parsed: ParsedEvent[] = [];
  let unreadableRepeating = 0;
  for (const [index, chunk] of bodyChunks(lines, 'VEVENT').entries()) {
    const event = parseEvent(chunk, index + 1, calendarTimeZone, personTimeZone);
    if (!event) continue;
    if (event.rrule === undefined && event.recurrenceText) unreadableRepeating += 1;
    parsed.push(event);
  }
  const exceptions = new Map<string, Map<string, ParsedEvent>>();
  for (const event of parsed) {
    if (!event.recurrenceId) continue;
    let byKey = exceptions.get(event.uid);
    if (!byKey) { byKey = new Map(); exceptions.set(event.uid, byKey); }
    byKey.set(event.recurrenceId.key, event);
  }
  const events: MaterializedEvent[] = [];
  for (const base of parsed) {
    if (base.recurrenceId || base.status === 'CANCELLED') continue;
    const occurrences = base.rrule ? expandOccurrences(base, lower, upper) : [{ start: base.start, end: base.end }];
    for (const occurrence of occurrences) {
      const exception = exceptions.get(base.uid)?.get(occurrence.start.key);
      const source = exception ?? base;
      if (exception?.status === 'CANCELLED' || source.status === 'CANCELLED') continue;
      const duration = base.end.date.getTime() - base.start.date.getTime();
      const start = exception ? source.start : occurrence.start;
      const end = exception ? source.end : occurrence.end ?? fromDuration(start, duration, personTimeZone);
      const eventStart = start.date.getTime(), eventEnd = Math.max(end.date.getTime(), eventStart);
      if (outside(start, end, eventStart, eventEnd, lower, upper, personTimeZone)) continue;
      events.push(materialize(base, source, start, eventEnd, lower, personTimeZone));
    }
  }
  // A moved exception can land in the window even when its original occurrence is before `from`.
  for (const event of parsed.filter((item) => item.recurrenceId && item.status !== 'CANCELLED')) {
    const eventStart = event.start.date.getTime();
    if (outside(event.start, event.end, eventStart, event.end.date.getTime(), lower, upper, personTimeZone)
      || events.some((item) => item.id === `${event.uid}:${event.start.key}`)) continue;
    events.push(materialize(event, event, event.start, event.end.date.getTime(), lower, personTimeZone));
  }
  events.sort((a, b) => a._startMs - b._startMs || a.title.localeCompare(b.title));
  const { clashes, free } = deriveWorkingHours(events, lower, upper, personTimeZone, policy.secretaryFirstRun.defaultWorkingHours);
  const resultEvents = events.map(({ _startMs: _s, _endMs: _e, ...event }) => event);
  return {
    ok: true, events: resultEvents, clashes, free,
    ...(unreadableRepeating ? { notice: 'Some repeating events could not be read. Only their first date is shown.' } : {}),
  };
}

/** Outside the window: ended before it or begins after it. One that is still running at its start is inside. */
function outside(start: IcsDate, end: IcsDate, startMs: number, endMs: number, lower: number, upper: number, zone: string): boolean {
  if (start.wholeDay) return wallKey(start.wall, true) >= dayKey(upper, zone) || (wallKey(end.wall, true) <= dayKey(lower, zone) && wallKey(start.wall, true) < dayKey(lower, zone));
  return startMs >= upper || (endMs <= lower && startMs < lower);
}
function dayKey(at: number, zone: string): string { return wallKey(formatWall(new Date(at), zone), true); }

function materialize(base: ParsedEvent, source: ParsedEvent, start: IcsDate, endMs: number, lower: number, zone: string): MaterializedEvent {
  const fromDay = localDateKey(new Date(lower), zone), localDay = localDateKey(start.date, zone);
  return {
    id: `${base.uid || base.index}:${start.key}`, title: source.title,
    ...(source.location ? { location: source.location } : {}),
    ...(source.url ? { url: source.url } : {}),
    ...(source.joinUrl ? { joinUrl: source.joinUrl } : {}),
    ...(source.mapUrl ? { mapUrl: source.mapUrl } : {}),
    start: start.date.toISOString(), end: new Date(endMs).toISOString(),
    ...(localDay <= fromDay ? { day: 'today' as const } : localDay === addLocalDays(fromDay, 1) ? { day: 'tomorrow' as const } : {}),
    ...(start.wholeDay ? { wholeDay: true } : {}), _startMs: start.date.getTime(), _endMs: endMs,
  };
}

function calendarPolicy(): CalendarPolicy {
  const raw = parse(readFileSync(join(policiesDir(), 'bot-memory.yaml'), 'utf8')) as Partial<CalendarPolicy>;
  if (!raw.watch || !Number.isSafeInteger(raw.watch.fetchTimeoutMs) || raw.watch.fetchTimeoutMs <= 0
    || !raw.secretaryFirstRun || !Number.isSafeInteger(raw.secretaryFirstRun.maxCalendarChars) || raw.secretaryFirstRun.maxCalendarChars <= 0
    || typeof raw.secretaryFirstRun.defaultWorkingHours !== 'string') throw new Error('Invalid calendar policy');
  return raw as CalendarPolicy;
}

function normalizeCalendarUrl(address: string): string | null {
  const candidate = address.trim().replace(/^webcal:\/\//iu, 'https://');
  try { const url = new URL(candidate); return url.protocol === 'https:' ? url.href : null; } catch { return null; }
}

async function fetchCalendar(initialUrl: string, timeoutMs: number, maxChars: number): Promise<string | null | undefined> {
  let url = initialUrl; const seen = new Set<string>();
  // not-policy: bounded redirect-cycle guard; fetch limits themselves come from bot-memory.yaml.
  for (let redirects = 0; redirects <= 5; redirects += 1) {
    if (seen.has(url)) return null; seen.add(url);
    const controller = new AbortController(), timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
    const response = await fetch(url, { signal: controller.signal, redirect: 'manual' });
    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get('location'); if (!location) return null;
      try { const next = new URL(location, url); if (next.protocol !== 'https:') return null; url = next.href; continue; } catch { return null; }
    }
    if (!response.ok) return null;
    return await readResponseBounded(response, maxChars);
    } finally { clearTimeout(timer); } // the time covers the body too: a calendar may also stop in the middle
  }
  return null;
}

async function readResponseBounded(response: Response, maxChars: number): Promise<string | undefined> {
  if (!response.body) { const text = await response.text(); return text.length > maxChars ? undefined : text; }
  const reader = response.body.getReader(), decoder = new TextDecoder(); let text = '';
  try {
    while (true) { const chunk = await reader.read(); if (chunk.done) break; text += decoder.decode(chunk.value, { stream: true }); if (text.length > maxChars) { await reader.cancel(); return undefined; } }
    text += decoder.decode(); return text.length > maxChars ? undefined : text;
  } finally { reader.releaseLock(); }
}

function unfoldIcs(body: string): string[] {
  const lines: string[] = [];
  for (const line of body.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n')) {
    if (/^[ \t]/u.test(line) && lines.length) lines[lines.length - 1] += line.slice(1); else lines.push(line);
  }
  return lines;
}
function bodyChunks(lines: string[], kind: string): string[][] {
  const chunks: string[][] = []; let active: string[] | null = null;
  for (const line of lines) { if (line.toUpperCase() === `BEGIN:${kind}`) active = []; else if (line.toUpperCase() === `END:${kind}`) { if (active) chunks.push(active); active = null; } else if (active) active.push(line); }
  return chunks;
}
function propertyValue(lines: string[], name: string): string | undefined { return lines.map(parseProperty).find((item) => item.name === name.toUpperCase())?.value; }
function parseProperty(line: string): IcsProperty {
  const colon = line.indexOf(':'), left = colon < 0 ? line : line.slice(0, colon), value = colon < 0 ? '' : line.slice(colon + 1).trim();
  const [name, ...paramParts] = left.split(';'), params: Record<string, string> = {};
  for (const part of paramParts) { const equals = part.indexOf('='); if (equals > 0) params[part.slice(0, equals).toUpperCase()] = part.slice(equals + 1).replace(/^"|"$/g, ''); }
  return { name: name!.toUpperCase(), params, value };
}

function plainText(value: string | undefined): string | undefined { return value?.replace(/\\([nN\\;,])/g, (_all, one: string) => one.toLowerCase() === 'n' ? ' ' : one).trim(); }

function safeHttpUrl(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  try {
    const parsed = new URL(raw.trim());
    return parsed.protocol === 'https:' || parsed.protocol === 'http:' ? parsed.href : undefined;
  } catch {
    return undefined;
  }
}

function isMapUrl(urlHref: string): boolean {
  try {
    const { hostname, pathname } = new URL(urlHref);
    return hostname === 'maps.apple.com' || hostname === 'maps.google.com' || ((hostname === 'www.google.com' || hostname === 'google.com') && /^\/maps(?:\/|$)/u.test(pathname));
  } catch {
    return false;
  }
}

function extractJoinUrl(props: IcsProperty[], location: string | undefined, description: string | undefined): string | undefined {
  const fields = [['X-GOOGLE-CONFERENCE', 'CONFERENCE', 'URL'].map((name) => props.find((item) => item.name === name)?.value), [location, description]];
  return meetingLinkIn(fields.flat()) ?? undefined;
}

function extractMapUrl(location: string | undefined): string | undefined {
  const trimmed = location?.trim();
  if (!trimmed) return undefined;
  const asUrl = safeHttpUrl(trimmed);
  if (asUrl) return isMapUrl(asUrl) ? asUrl : undefined;
  if (/^https?:\/\//iu.test(trimmed)) return undefined;
  return `https://maps.apple.com/?q=${encodeURIComponent(trimmed)}`;
}

function parseEvent(lines: string[], index: number, calendarTimeZone: string, personTimeZone: string): ParsedEvent | null {
  const props = lines.map(parseProperty), startProp = props.find((item) => item.name === 'DTSTART'); if (!startProp) return null;
  const start = parseIcsDate(startProp, calendarTimeZone, personTimeZone); if (!start) return null;
  const endProp = props.find((item) => item.name === 'DTEND'), end = endProp ? parseIcsDate(endProp, calendarTimeZone, personTimeZone) : fromDuration(start, 0, personTimeZone); if (!end) return null;
  const rruleText = props.find((item) => item.name === 'RRULE')?.value, rrule = rruleText ? parseRule(rruleText, calendarTimeZone, personTimeZone) : undefined;
  const uid = props.find((item) => item.name === 'UID')?.value || `event-${index}`, exdates = new Set<string>();
  for (const prop of props.filter((item) => item.name === 'EXDATE')) for (const value of prop.value.split(',')) { const date = parseIcsDate({ ...prop, value }, calendarTimeZone, personTimeZone); if (date) exdates.add(date.key); }
  const recurrenceProp = props.find((item) => item.name === 'RECURRENCE-ID'), recurrenceId = recurrenceProp ? parseIcsDate(recurrenceProp, calendarTimeZone, personTimeZone) : undefined;
  const title = plainText(props.find((item) => item.name === 'SUMMARY')?.value) || 'Untitled event', location = plainText(props.find((item) => item.name === 'LOCATION')?.value);
  const description = plainText(props.find((item) => item.name === 'DESCRIPTION')?.value);
  // Of the entry's text only the address of the meeting goes on: these entries also reach the lists of the secretary.
  const url = meetingLinkIn([...['URL', 'X-GOOGLE-CONFERENCE', 'CONFERENCE'].map((name) => props.find((item) => item.name === name)?.value), location, description]);
  const joinUrl = extractJoinUrl(props, location, description), mapUrl = extractMapUrl(location);
  return { index, uid, title, ...(location ? { location } : {}), ...(url ? { url } : {}), ...(joinUrl ? { joinUrl } : {}), ...(mapUrl ? { mapUrl } : {}), start, end, status: props.find((item) => item.name === 'STATUS')?.value.toUpperCase(), ...(recurrenceId ? { recurrenceId } : {}), ...(rrule ? { rrule } : {}), ...(rruleText && !rrule ? { recurrenceText: rruleText } : {}), exdates };
}

function parseIcsDate(prop: IcsProperty, calendarTimeZone: string, personTimeZone: string): IcsDate | null {
  const value = prop.value.trim(), wholeDay = prop.params.VALUE?.toUpperCase() === 'DATE' || /^\d{8}$/u.test(value), normalized = value.replace(/Z$/u, ''), match = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2}))?$/u.exec(normalized); if (!match) return null;
  const wall: WallTime = { year: Number(match[1]), month: Number(match[2]), day: Number(match[3]), hour: Number(match[4] ?? 0), minute: Number(match[5] ?? 0), second: Number(match[6] ?? 0) };
  const zone = wholeDay ? personTimeZone : prop.value.endsWith('Z') ? 'UTC' : prop.params.TZID || calendarTimeZone, date = wallToDate(wall, zone); if (!date) return null;
  return { date, wholeDay, wall, key: wholeDay ? wallKey(wall, true) : String(date.getTime()), zone };
}

function parseRule(value: string, calendarTimeZone: string, personTimeZone: string): RecurrenceRule | null {
  const parts = new Map(value.split(';').map((part) => { const [key, val] = part.split('=', 2); return [key!.toUpperCase(), val ?? '']; })), freq = parts.get('FREQ')?.toUpperCase();
  if (freq !== 'DAILY' && freq !== 'WEEKLY' && freq !== 'MONTHLY' && freq !== 'YEARLY') return null;
  const interval = Number(parts.get('INTERVAL') ?? '1'); if (!Number.isSafeInteger(interval) || interval < 1) return null;
  const byDay = (parts.get('BYDAY') ?? '').split(',').filter(Boolean).map((item) => { const match = /^([+-]?\d{1,2})?(SU|MO|TU|WE|TH|FR|SA)$/u.exec(item.toUpperCase()); if (!match) return null; return { weekday: WEEKDAYS.indexOf(match[2] as typeof WEEKDAYS[number]), ...(match[1] ? { ordinal: Number(match[1]) } : {}) }; });
  if (byDay.some((item) => item === null)) return null;
  const byMonthDay = parseInts(parts.get('BYMONTHDAY')), byMonth = parseInts(parts.get('BYMONTH')); if (!byMonthDay || !byMonth || (byMonth.length && byMonth.some((item) => item < 1 || item > 12))) return null;
  let until: Date | undefined; if (parts.get('UNTIL')) { const parsed = parseIcsDate({ name: 'UNTIL', params: {}, value: parts.get('UNTIL')! }, calendarTimeZone, personTimeZone); if (!parsed) return null; until = parsed.date; }
  const count = parts.get('COUNT') === undefined ? undefined : Number(parts.get('COUNT')); if (count !== undefined && (!Number.isSafeInteger(count) || count < 1)) return null;
  const known = new Set(['FREQ', 'INTERVAL', 'COUNT', 'UNTIL', 'BYDAY', 'BYMONTHDAY', 'BYMONTH', 'WKST']); if ([...parts.keys()].some((key) => !known.has(key))) return null;
  const weekStart = WEEKDAYS.indexOf((parts.get('WKST')?.toUpperCase() ?? 'MO') as typeof WEEKDAYS[number]); if (weekStart < 0) return null;
  return { weekStart, freq, interval, ...(count === undefined ? {} : { count }), ...(until ? { until } : {}), byDay: byDay as Array<{ weekday: number; ordinal?: number }>, byMonthDay, byMonth };
}
function parseInts(value: string | undefined): number[] | null { if (!value) return []; const result = value.split(',').map(Number); return result.every((item) => Number.isSafeInteger(item) && item !== 0) ? result : null; }

function expandOccurrences(base: ParsedEvent, lower: number, upper: number): Array<{ start: IcsDate; end: IcsDate }> {
  const rule = base.rrule!, duration = base.end.date.getTime() - base.start.date.getTime(), out: Array<{ start: IcsDate; end: IcsDate }> = [], zone = base.start.zone, start = base.start.wall; let generated = 0;
  // A calendar holds years of repeats. Only those near the window are worked out in their zone; the others are counted by their wall time.
  const margin = 2 * DAY_MS, soonest = lower - Math.max(0, duration) - margin, latest = upper + margin; // not-policy: no zone is two days off
  const past = (wall: WallTime) => wallMs(wall) > latest || (rule.count !== undefined && generated >= rule.count);
  const emit = (wall: WallTime) => { if (past(wall)) return; if (wallMs(wall) < soonest) { generated += 1; return; } const date = wallToDate(wall, zone); if (!date || (rule.until && date > rule.until) || (rule.count !== undefined && generated >= rule.count)) return; generated += 1; const item: IcsDate = { date, wholeDay: base.start.wholeDay, wall, key: base.start.wholeDay ? wallKey(wall, true) : String(date.getTime()), zone }; if (!base.exdates.has(item.key)) out.push({ start: item, end: fromDuration(item, duration, zone) }); };
  if (rule.freq === 'DAILY') for (let n = 0; ; n += 1) { const wall = addWallDays(start, n * rule.interval); if (past(wall)) break; if (!rule.byDay.length || rule.byDay.some((item) => item.weekday === weekday(wall))) emit(wall); }
  else if (rule.freq === 'WEEKLY') { const days = rule.byDay.length ? rule.byDay.map((item) => item.weekday) : [weekday(start)]; for (let week = 0; ; week += rule.interval) { const first = addWallDays(start, -((weekday(start) - rule.weekStart + 7) % 7) + week * 7); if (past(first)) break; for (const day of days) { const wall = addWallDays(first, (day - rule.weekStart + 7) % 7); if (week === 0 && wallKey(wall) < wallKey(start)) continue; emit(wall); } } }
  else if (rule.freq === 'MONTHLY') for (let n = 0; ; n += rule.interval) { const month = addWallMonths(start, n); if (past({ ...month, day: 1 })) break; for (const day of monthCandidates(month, rule.byMonthDay, rule.byDay, start.day)) if (n > 0 || day >= start.day) emit({ ...month, day }); }
  else for (let n = 0; ; n += rule.interval) { const year = start.year + n, months = rule.byMonth.length ? rule.byMonth : [start.month]; for (const month of months) { const anchor = { ...start, year, month, day: 1 }; for (const day of monthCandidates(anchor, rule.byMonthDay, rule.byDay, start.day)) if (wallMs({ ...anchor, day }) >= wallMs(start)) emit({ ...anchor, day }); } if (past({ ...start, year, month: 1, day: 1 })) break; }
  return out;
}
function wallMs(wall: WallTime): number { return Date.UTC(wall.year, wall.month - 1, wall.day, wall.hour, wall.minute, wall.second); }
function monthCandidates(anchor: WallTime, byMonthDay: number[], byDay: Array<{ weekday: number; ordinal?: number }>, fallbackDay = anchor.day): number[] { const max = daysInMonth(anchor.year, anchor.month); if (byMonthDay.length) return byMonthDay.map((day) => day > 0 ? day : max + day + 1).filter((day) => day >= 1 && day <= max); if (byDay.length) return byDay.flatMap((item) => { const matches = Array.from({ length: max }, (_, i) => i + 1).filter((day) => weekday({ ...anchor, day }) === item.weekday); if (item.ordinal) return [item.ordinal > 0 ? matches[item.ordinal - 1] : matches[matches.length + item.ordinal]].filter((day): day is number => day !== undefined); return matches; }); return fallbackDay <= max ? [fallbackDay] : []; }

function deriveWorkingHours(events: MaterializedEvent[], lower: number, upper: number, zone: string, workingHours: string): { clashes: CalendarClash[]; free: CalendarFreeSlot[] } {
  const match = /^(\d{2}):(\d{2})-(\d{2}):(\d{2})$/u.exec(workingHours.trim()); if (!match) return { clashes: [], free: [] }; const startMinute = Number(match[1]) * 60 + Number(match[2]), endMinute = Number(match[3]) * 60 + Number(match[4]); if (startMinute >= endMinute) return { clashes: [], free: [] };
  const days = new Set<string>(); for (let t = lower; t < upper; t += DAY_MS) days.add(localDateKey(new Date(t), zone)); const clashes: CalendarClash[] = [], free: CalendarFreeSlot[] = [], said = new Set<string>();
  for (const day of days) { const dayStart = wallToDate(parseDay(day, startMinute), zone)?.getTime(), dayEnd = wallToDate(parseDay(day, endMinute), zone)?.getTime(); if (dayStart === undefined || dayEnd === undefined) continue; const relevant = events.filter((event) => !event.wholeDay && event._endMs > dayStart && event._startMs < dayEnd), merged: Array<{ start: number; end: number }> = [];
    for (const event of relevant) { const start = Math.max(event._startMs, dayStart), end = Math.min(event._endMs, dayEnd), previous = merged.at(-1); if (previous && start <= previous.end) previous.end = Math.max(previous.end, end); else merged.push({ start, end }); }
    for (let i = 0; i < relevant.length; i += 1) for (let j = i + 1; j < relevant.length; j += 1) {
      const first = relevant[i]!, second = relevant[j]!;
      if (first._startMs >= second._endMs || second._startMs >= first._endMs) continue;
      const time = formatLocalTime(new Date(Math.max(dayStart, first._startMs, second._startMs)), zone);
      const titles = [first.title, second.title].filter((title, index, list) => list.indexOf(title) === index).sort();
      const seen = `${day}\u0000${time}\u0000${titles.join('\u0000')}`;
      if (!said.has(seen)) { said.add(seen); clashes.push({ time, titles }); }
    }
    let cursor = dayStart; for (const interval of merged) { if (interval.start > cursor) free.push({ start: formatLocalTime(new Date(cursor), zone), end: formatLocalTime(new Date(interval.start), zone) }); cursor = Math.max(cursor, interval.end); } if (cursor < dayEnd) free.push({ start: formatLocalTime(new Date(cursor), zone), end: formatLocalTime(new Date(dayEnd), zone) });
  }
  return { clashes, free };
}

function fromDuration(start: IcsDate, duration: number, zone: string): IcsDate {
  if (start.wholeDay) {
    const wall = addWallDays(start.wall, Math.max(1, Math.round(duration / DAY_MS)));
    return { ...start, wall, date: wallToDate(wall, zone)!, key: wallKey(wall, true), zone };
  }
  const date = new Date(start.date.getTime() + duration);
  return { ...start, date, key: String(date.getTime()), zone };
}
function wallToDate(wall: WallTime, zone: string): Date | null { const naive = Date.UTC(wall.year, wall.month - 1, wall.day, wall.hour, wall.minute, wall.second); if (zone === 'UTC') return new Date(naive); try { let guess = naive; for (let i = 0; i < 3; i += 1) { const shown = formatWall(new Date(guess), zone); guess += naive - Date.UTC(shown.year, shown.month - 1, shown.day, shown.hour, shown.minute, shown.second); } return new Date(guess); } catch { return null; } }
const formatters = new Map<string, Intl.DateTimeFormat>(); // making one costs far more than using it
function formatterOf(zone: string): Intl.DateTimeFormat {
  let one = formatters.get(zone);
  if (!one) { one = new Intl.DateTimeFormat('en-US', { timeZone: zone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' }); formatters.set(zone, one); }
  return one;
}
function formatWall(date: Date, zone: string): WallTime { const parts = formatterOf(zone).formatToParts(date); const value = (type: string) => Number(parts.find((part) => part.type === type)?.value ?? 0); return { year: value('year'), month: value('month'), day: value('day'), hour: value('hour'), minute: value('minute'), second: value('second') }; }
function localDateKey(date: Date, zone: string): string { const wall = formatWall(date, zone); return `${wall.year.toString().padStart(4, '0')}-${wall.month.toString().padStart(2, '0')}-${wall.day.toString().padStart(2, '0')}`; }
function parseDay(day: string, minute: number): WallTime { const [year, month, date] = day.split('-').map(Number); return { year: year!, month: month!, day: date!, hour: Math.floor(minute / 60), minute: minute % 60, second: 0 }; }
function addLocalDays(day: string, count: number): string { const [year, month, date] = day.split('-').map(Number), next = new Date(Date.UTC(year!, month! - 1, date! + count)); return `${next.getUTCFullYear()}-${String(next.getUTCMonth() + 1).padStart(2, '0')}-${String(next.getUTCDate()).padStart(2, '0')}`; }
function addWallDays(wall: WallTime, count: number): WallTime { const date = new Date(Date.UTC(wall.year, wall.month - 1, wall.day + count)); return { ...wall, year: date.getUTCFullYear(), month: date.getUTCMonth() + 1, day: date.getUTCDate() }; }
function addWallMonths(wall: WallTime, count: number): WallTime { const date = new Date(Date.UTC(wall.year, wall.month - 1 + count, 1)); return { ...wall, year: date.getUTCFullYear(), month: date.getUTCMonth() + 1, day: Math.min(wall.day, daysInMonth(date.getUTCFullYear(), date.getUTCMonth() + 1)) }; }
function daysInMonth(year: number, month: number): number { return new Date(Date.UTC(year, month, 0)).getUTCDate(); }
function weekday(wall: WallTime): number { return new Date(Date.UTC(wall.year, wall.month - 1, wall.day)).getUTCDay(); }
function wallKey(wall: WallTime, dateOnly = false): string { return `${wall.year.toString().padStart(4, '0')}${String(wall.month).padStart(2, '0')}${String(wall.day).padStart(2, '0')}${dateOnly ? '' : `T${String(wall.hour).padStart(2, '0')}${String(wall.minute).padStart(2, '0')}${String(wall.second).padStart(2, '0')}`}`; }
function formatLocalTime(date: Date, zone: string): string { const wall = formatWall(date, zone); return `${String(wall.hour).padStart(2, '0')}:${String(wall.minute).padStart(2, '0')}`; }
