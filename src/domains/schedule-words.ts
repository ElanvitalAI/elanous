// CHAT-SCHEDULE-OWN-CLOCK — the words for a repeating time, in the person's language. Pure, no imports: the chat card, the Automations
// page (browser) and the line the service writes when an Automation starts all say the same thing.

const locale = (ko: boolean): string => (ko ? 'ko-KR' : 'en-US');
/** One known week in UTC: 2026-12-20 is a Sunday. */
const weekday = (day: number, ko: boolean): string => new Intl.DateTimeFormat(locale(ko), { weekday: 'long', timeZone: 'UTC' }).format(new Date(Date.UTC(2026, 11, 20 + day)));
const clock = (hour: number, minute: number, ko: boolean): string =>
  new Intl.DateTimeFormat(locale(ko), { hour: 'numeric', minute: '2-digit', hour12: true, timeZone: 'UTC' }).format(new Date(Date.UTC(2026, 11, 20, hour, minute)));

/** «매주 월요일 오전 9:00» · "Every Monday 9:00 AM". A rule that is not daily or weekly at one time has no words here. */
export function repeatText(rule: string, ko: boolean): string | null {
  const m = /^(\d{1,2}) (\d{1,2}) \* \* ([0-7]|\*)$/.exec(rule.trim());
  if (!m) return null;
  const at = clock(Number(m[2]), Number(m[1]), ko);
  if (m[3] === '*') return ko ? `매일 ${at}` : `Every day ${at}`;
  const day = weekday(Number(m[3]) % 7, ko);
  return ko ? `매주 ${day} ${at}` : `Every ${day} ${at}`;
}

/** «12월 28일 월요일 오전 9:00» · "Monday, December 28 at 9:00 AM". */
export function momentText(iso: string, ko: boolean, timeZone?: string): string {
  const at = new Date(iso);
  if (!Number.isFinite(at.getTime())) return '';
  const part = (options: Intl.DateTimeFormatOptions): string => new Intl.DateTimeFormat(locale(ko), { ...options, ...(timeZone ? { timeZone } : {}) }).format(at);
  const day = part({ month: 'long', day: 'numeric' });
  const name = part({ weekday: 'long' });
  const time = part({ hour: 'numeric', minute: '2-digit', hour12: true });
  return ko ? `${day} ${name} ${time}` : `${name}, ${day} at ${time}`;
}

export function zoneText(timeZone: string, ko: boolean): string {
  try {
    return new Intl.DateTimeFormat(locale(ko), { timeZone, timeZoneName: 'long' }).formatToParts(new Date(0)).find(p => p.type === 'timeZoneName')?.value ?? timeZone;
  } catch { return timeZone; }
}
