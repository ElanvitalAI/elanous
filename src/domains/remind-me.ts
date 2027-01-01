import { nextTime, validTimeSchedule } from '../event-rules/at-time.js';
import type { LLMToolSpec } from '../llm/tool-spec.js';

export const REMIND_ME_SPEC: LLMToolSpec = {
  name: 'remind_me',
  description: 'Make a phone reminder, once or on chosen weekdays, at a local time. Call it at once when what and when are said. You are not told the date or the time of today: for «in 30 minutes» give in_minutes, for «tomorrow» or «in 3 days» give in_days, and for another day ask first without a day, the answer says what today is. A part of the day without an hour is an hour: morning 09:00, noon 12:00, afternoon 15:00, evening 19:00. Afterwards say in words which day and time was set. No AI runs at the reminder time. To take one back, use undo with its id, or without an id to see the ones that are set. The phone must have registered its time zone.',
  parameters: {
    type: 'object',
    properties: {
      action: { type: 'string', enum: ['create', 'undo'], description: 'Create a reminder or undo one.' },
      name: { type: 'string', description: 'What the person is told, as a short thing and without the words that ask for it: «Dentist», not «tell me about the dentist». Private, shown inside the app only.' },
      time: { type: 'string', description: 'Local time HH:MM.' },
      in_minutes: { type: 'number', description: 'For a one-off reminder soon, whole minutes from now, up to one week; an hour is 60. Then give no time and no day.' },
      in_days: { type: 'number', description: 'For a one-off reminder, days from today on the phone: 0 today, 1 tomorrow.' },
      date: { type: 'string', description: 'For a one-off reminder, local date YYYY-MM-DD.' },
      days: { type: 'array', items: { type: 'number' }, description: 'For repetition, weekdays: Sunday 0 through Saturday 6.' },
      id: { type: 'string', description: 'The reminder id to undo; leave it out when you do not have it.' },
    },
    required: ['action'],
  },
};

const WEEK_MINUTES = 7 * 24 * 60; // not-policy: «in N minutes» is for soon; later than a week has a day
const MOST_DAYS = 3_660; // not-policy: ten years; a date further away is no reminder, and a huge number is no date at all
const MINUTE = 60_000, DAY = 86_400_000; // not-policy: milliseconds in a minute and in a calendar day
/** The phone's calendar and clock at one moment. */
function onPhone(at: number, zone: string): { readonly date: string; readonly time: string; readonly weekday: string } {
  const part = (options: Intl.DateTimeFormatOptions, lang = 'en-CA') => new Intl.DateTimeFormat(lang, { timeZone: zone, ...options }).format(at);
  return { date: part({ year: 'numeric', month: '2-digit', day: '2-digit' }), time: part({ hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }), weekday: part({ weekday: 'long' }, 'en-US') };
}

interface ReminderDoor { owner(request: Request): Promise<Response> }
interface ReminderEnvironment { door: ReminderDoor | null; zone: string | null | undefined; phones: number }

export async function remindMe(args: Record<string, unknown>, supplied?: ReminderEnvironment, now: Date = new Date()): Promise<unknown> {
  const env = supplied ?? await (async () => {
    const [{ eventRulesForChat }, { noticeDoor }] = await Promise.all([import('../nexus/api/event-rules.js'), import('../notices/notice-door.js')]);
    try { const notices = noticeDoor(); return { door: eventRulesForChat(), zone: notices.settings().phoneZone, phones: notices.phonesHere() }; }
    catch { return { door: null, zone: null, phones: 0 }; }
  })();
  if (!env.door) return { error: 'reminders-unavailable' };
  if (args.action === 'undo') {
    const list = await (await env.door.owner(new Request('http://localhost/v1/event-rules'))).json() as { rules: { id: string; trigger: string; target: string; on: boolean; name: string; time: string; date: string; days: number[] }[] };
    // An id is not always at hand in a later turn: what is set is told instead, and nothing is guessed.
    if (typeof args.id !== 'string' || !args.id) return { undone: false, next: 'Undo the one the person means by its id. If two fit, ask which.', reminders: list.rules.filter(rule => rule.trigger === 'time' && rule.target === 'phone' && rule.on).map(({ id, name, time, date, days }) => ({ id, name, time, ...(date ? { date } : { days }) })) };
    if (!list.rules.some(rule => rule.id === args.id && rule.trigger === 'time' && rule.target === 'phone')) return { error: 'not-there' };
    const response = await env.door.owner(new Request('http://localhost/v1/event-rules', { method: 'POST', body: JSON.stringify({ do: 'end', id: args.id }) }));
    return response.json();
  }
  if (args.action !== 'create') return { error: 'action' };
  if (!env.phones || !env.zone) return { error: 'phone-timezone-unavailable' };
  // The day is counted here, by the phone's own calendar: a chat is not told the date and must not guess it.
  const { zone } = env, here = onPhone(now.getTime(), zone), today = here.date;
  const inMinutes = args.in_minutes, inDays = args.in_days, days = Array.isArray(args.days) && args.days.length ? args.days : undefined;
  let time = args.time, date = args.date, at: number | undefined;
  if (inMinutes !== undefined && inMinutes !== null) {
    if (typeof inMinutes !== 'number' || !Number.isInteger(inMinutes) || inMinutes < 1 || inMinutes > WEEK_MINUTES) return { error: 'in_minutes', allowed: `whole minutes from 1 to ${WEEK_MINUTES}` };
    if (time || date || days || (inDays !== undefined && inDays !== null)) return { error: 'minutes-or-day', today }; // two answers to «when»: neither is taken
    at = Math.ceil((now.getTime() + inMinutes * MINUTE) / MINUTE) * MINUTE; // the phone rings on whole minutes, and never earlier than asked
    ({ time, date } = onPhone(at, zone));
  } else if (inDays !== undefined && inDays !== null) {
    if (typeof inDays !== 'number' || !Number.isInteger(inDays) || inDays < 0 || inDays > MOST_DAYS) return { error: 'in_days', allowed: `whole days from 0 to ${MOST_DAYS}`, today };
    date = new Date(Date.parse(`${today}T00:00:00Z`) + inDays * DAY).toISOString().slice(0, 10);
  }
  if (!date && !days) return { error: 'day-needed', today, weekday: here.weekday };
  if (at === undefined && typeof time === 'string' && typeof date === 'string' && validTimeSchedule({ time, date }) && nextTime({ time, date }, zone, now.getTime()) === null) return { error: 'already-past', today, now: here.time };
  const response = await env.door.owner(new Request('http://localhost/v1/event-rules', { method: 'POST', body: JSON.stringify({ do: 'add', rule: {
    name: args.name, trigger: 'time', action: 'notify', target: 'phone', time, date, days, timezone: zone, at,
  } }) }));
  const body = await response.json() as { error?: string; rule?: { id: string; time: string; date: string; days: number[] } };
  if (!response.ok || !body.rule) return { error: body.error ?? 'reminder-refused', today };
  return { id: body.rule.id, time: body.rule.time, date: body.rule.date, days: body.rule.days, ...(body.rule.date ? { today, weekday: onPhone(Date.parse(`${body.rule.date}T12:00:00Z`), 'UTC').weekday } : {}), timezone: zone, target: 'phone', undo: true };
}
