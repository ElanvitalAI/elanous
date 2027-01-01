/**
 * NEXT-MEETING-AT-ONE-PRESS — read-only look action that reads connected calendars
 * and returns the next non-all-day event, or the one that runs until it ends, with at most two buttons: an allowlisted
 * meeting-service join link and a map link for its physical location.
 */
import { readSchedule } from '../connections/calendar-port.js';
import { meetingLinkIn } from '../connections/meeting-link.js';
import { debug } from '../debug/log.js';
import { listSecretIdsAsync } from '../nexus/config/secrets/index.js';
import type { CalendarEvent, ReadScheduleFn } from '../secretary/first-run.js';

export type MeetingButtonKind = 'join' | 'map';
export interface NextMeetingButton {
  readonly kind: MeetingButtonKind;
  readonly label: string;
  readonly url: string;
}
export interface NextMeetingRow {
  readonly id: string;
  readonly title: string;
  readonly startTime: string;
  readonly startAt: string;
  readonly endAt: string;
  /** It runs now: the row stays, with its buttons, until it ends. */
  readonly started: boolean;
  readonly minutesUntil: number;
  readonly withinHour: boolean;
  readonly joinUrl?: string;
  readonly mapUrl?: string;
  readonly buttons: readonly NextMeetingButton[];
}
export interface NextMeetingDone {
  readonly status: number;
  readonly body: {
    readonly ok?: true;
    readonly present?: boolean;
    readonly said?: string;
    readonly meeting?: NextMeetingRow;
    /** How many calendars could not be read while others could: a meeting may be missing. */
    readonly unread?: number;
    readonly error?: string;
  };
}

const CALENDAR_SECRET_PREFIX = 'secretary-calendar:';
const LOOKAHEAD_MS = 2 * 86_400_000; // not-policy: look ahead 48 hours for the next meeting
const LOOKBACK_MS = 86_400_000; // not-policy: what runs a day or longer is no meeting to join
const CLOSE_MS = 10 * 60_000; // not-policy: another one that begins this soon goes before the one that runs
const NO_END_MS = 30 * 60_000; // not-policy: how long one without an end stands
const HOUR_MINUTES = 60; // not-policy: 60 minutes in one hour

export function extractMapUrl(location: string | undefined): string | null {
  const place = location?.trim();
  if (!place) return null;
  if (/^https?:\/\/\S+$/iu.test(place)) return null;
  return `https://maps.apple.com/?q=${encodeURIComponent(place)}`;
}

function formatStartTime(ms: number, timeZone: string): string {
  return new Intl.DateTimeFormat('en-GB', { timeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(ms));
}

function formatRemaining(minutesUntil: number, lang: 'ko' | 'en'): string {
  if (minutesUntil < HOUR_MINUTES) return lang === 'ko' ? `${minutesUntil}분 뒤` : `in ${minutesUntil}m`;
  const hours = Math.floor(minutesUntil / HOUR_MINUTES);
  const mins = minutesUntil % HOUR_MINUTES;
  if (mins === 0) return lang === 'ko' ? `${hours}시간 뒤` : `in ${hours}h`;
  return lang === 'ko' ? `${hours}시간 ${mins}분 뒤` : `in ${hours}h ${mins}m`;
}

export async function readNextMeeting(opts: {
  readonly lang: 'ko' | 'en';
  readonly now?: () => number;
  readonly timeZone?: string;
  readonly connections?: readonly string[];
  readonly readSchedule?: ReadScheduleFn;
}): Promise<NextMeetingDone> {
  const nowMs = (opts.now ?? Date.now)();
  const timeZone = opts.timeZone ?? (Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC');
  const connections = opts.connections ?? (await listSecretIdsAsync()).filter((id) => id.startsWith(CALENDAR_SECRET_PREFIX));
  const nothing: NextMeetingDone = { status: 200, body: { ok: true, present: false, said: opts.lang === 'ko' ? '다음 일정이 없어요' : 'No next meeting' } };
  if (connections.length === 0) {
    debug.log('actions', 'next-meeting', { connections: 0, found: false });
    return nothing;
  }

  const readFn = opts.readSchedule ?? readSchedule;
  const from = new Date(nowMs - LOOKBACK_MS).toISOString();
  const to = new Date(nowMs + LOOKAHEAD_MS).toISOString();
  const upcoming: { event: CalendarEvent; startMs: number; endMs: number }[] = [];
  let succeeded = 0;
  let unread = 0;
  let lastError = 'unreachable';

  for (const connection of connections) {
    const botId = connection.startsWith(CALENDAR_SECRET_PREFIX) ? connection.slice(CALENDAR_SECRET_PREFIX.length) || 'secretary' : 'secretary';
    const result = await readFn({ botId, connection, from, to, timeZone }).catch(() => ({ ok: false as const, reason: 'unreachable' as const }));
    if (!result.ok) {
      lastError = result.reason;
      unread += 1;
      continue;
    }
    succeeded += 1;
    for (const event of result.events) {
      if (event.wholeDay) continue;
      const startMs = Date.parse(event.start);
      if (!Number.isFinite(startMs)) continue;
      const said = Date.parse(event.end), endMs = said > startMs ? said : startMs + NO_END_MS;
      if (endMs <= nowMs || (startMs <= nowMs && endMs - startMs >= LOOKBACK_MS)) continue;
      upcoming.push({ event, startMs, endMs });
    }
  }

  if (succeeded === 0) {
    debug.log('actions', 'next-meeting-failed', { connections: connections.length, reason: lastError }, { level: 'warn' });
    return {
      status: 502,
      body: {
        error: lastError,
        said: opts.lang === 'ko' ? '일정을 읽지 못했어요. 연결을 확인해 주세요' : 'Could not read the calendar. Check the connection',
      },
    };
  }

  const gap = unread ? (opts.lang === 'ko' ? ` · 달력 ${unread}개를 읽지 못했어요` : ` · calendars not read: ${unread}`) : '', missing = unread ? { unread } : {};
  if (unread) debug.log('actions', 'next-meeting-partly', { connections: connections.length, unread, reason: lastError }, { level: 'warn' });
  upcoming.sort((a, b) => a.startMs - b.startMs);
  const running = upcoming.filter((one) => one.startMs <= nowMs).at(-1), coming = upcoming.find((one) => one.startMs > nowMs);
  const next = running && !(coming && coming.startMs - nowMs <= CLOSE_MS) ? running : coming;
  if (!next) {
    debug.log('actions', 'next-meeting', { connections: connections.length, events: 0, found: false });
    return { status: 200, body: { ...nothing.body, said: `${nothing.body.said}${gap}`, ...missing } };
  }

  const startTime = formatStartTime(next.startMs, timeZone);
  const minutesUntil = Math.max(0, Math.ceil((next.startMs - nowMs) / 60_000)), started = next.startMs <= nowMs;
  const withinHour = minutesUntil <= HOUR_MINUTES;
  const joinUrl = meetingLinkIn([next.event.joinUrl, next.event.url, next.event.location]) ?? undefined;
  const mapUrl = extractMapUrl(next.event.location) ?? undefined;
  const buttons: NextMeetingButton[] = [];
  if (joinUrl) buttons.push({ kind: 'join', label: opts.lang === 'ko' ? '참여' : 'Join', url: joinUrl });
  if (mapUrl) buttons.push({ kind: 'map', label: opts.lang === 'ko' ? '지도' : 'Map', url: mapUrl });
  const said = `${startTime} ${next.event.title} · ${started ? (opts.lang === 'ko' ? '시작했어요' : 'started') : formatRemaining(minutesUntil, opts.lang)}${gap}`;

  debug.log('actions', 'next-meeting', {
    connections: connections.length,
    events: upcoming.length,
    found: true,
    hasJoin: !!joinUrl,
    hasMap: !!mapUrl,
    withinHour,
    minutesUntil,
  });

  return {
    status: 200,
    body: {
      ok: true,
      present: true,
      said,
      ...missing,
      meeting: {
        id: next.event.id,
        title: next.event.title,
        startTime,
        startAt: next.event.start,
        endAt: new Date(next.endMs).toISOString(),
        started,
        minutesUntil,
        withinHour,
        ...(joinUrl ? { joinUrl } : {}),
        ...(mapUrl ? { mapUrl } : {}),
        buttons,
      },
    },
  };
}
