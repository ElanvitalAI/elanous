/** A wall-clock reminder follows the zone currently reported by the phone. */
export interface TimeSchedule {
  readonly time: string;
  readonly date?: string;
  /** Sunday is 0; Saturday is 6. Used when date is absent. */
  readonly days?: readonly number[];
}

const DAY = 86_400_000; // not-policy: milliseconds in a civil calendar day
const formatters = new Map<string, Intl.DateTimeFormat>();
function formatter(zone: string): Intl.DateTimeFormat {
  let f = formatters.get(zone);
  if (!f) {
    f = new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
    formatters.set(zone, f);
  }
  return f;
}
function parts(at: number, zone: string): { year: number; month: number; day: number; hour: number; minute: number } {
  const out: Record<string, number> = {};
  for (const part of formatter(zone).formatToParts(at)) if (part.type !== 'literal') out[part.type] = Number(part.value);
  return { year: out.year!, month: out.month!, day: out.day!, hour: out.hour!, minute: out.minute! };
}
export function validTimeSchedule(value: TimeSchedule): boolean {
  if (!value || typeof value !== 'object' || typeof value.time !== 'string' || !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value.time)) return false;
  if (value.date !== undefined) {
    if (value.days !== undefined || !/^\d{4}-\d{2}-\d{2}$/.test(value.date)) return false;
    const date = new Date(`${value.date}T00:00:00Z`);
    return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value.date;
  }
  return Array.isArray(value.days) && value.days.length > 0 && value.days.every(day => Number.isInteger(day) && day >= 0 && day <= 6) && new Set(value.days).size === value.days.length;
}
/** Earliest matching instant for a civil minute. A repeated minute happens only once; a nonexistent minute has no instant. */
function instant(year: number, month: number, day: number, hour: number, minute: number, zone: string): number | null {
  const civil = Date.UTC(year, month - 1, day, hour, minute);
  const offsets = new Set<number>();
  // not-policy: samples on either side cover transitions near the requested civil day
  for (const probe of [civil - DAY, civil, civil + DAY]) {
    const p = parts(probe, zone);
    offsets.add(Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute) - probe);
  }
  const matches = [...offsets].map(offset => civil - offset).filter(at => {
    const p = parts(at, zone);
    return p.year === year && p.month === month && p.day === day && p.hour === hour && p.minute === minute;
  });
  return matches.length ? Math.min(...matches) : null;
}
/** First occurrence strictly after `after`; an invalid zone or schedule is rejected. */
export function nextTime(schedule: TimeSchedule, zone: string, after: number): number | null {
  if (!validTimeSchedule(schedule) || !Number.isFinite(after)) throw new RangeError('invalid time schedule');
  const local = parts(after, zone), [hour, minute] = schedule.time.split(':').map(Number) as [number, number];
  const start = schedule.date ? Date.parse(`${schedule.date}T00:00:00Z`) : Date.UTC(local.year, local.month - 1, local.day);
  const days = schedule.date ? 1 : 15; // not-policy: search a second week if the next civil time falls in a daylight-saving gap
  for (let i = 0; i < days; i++) {
    const d = new Date(start + i * DAY);
    if (!schedule.date && !schedule.days!.includes(d.getUTCDay())) continue;
    const at = instant(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate(), hour, minute, zone);
    if (at !== null && at > after) return at;
  }
  return null;
}
