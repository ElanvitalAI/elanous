import { cronMatches, matchField } from './cron-match.js';
import { calendarFields } from '../time/calendar.js';
import { resolveTimeZone } from '../time/time-zone.js';

/** Next scheduled instants in the runner's configured timezone, including DST folds/gaps. */
export function nextRuns(cron: string, now: Date, count = 5, opts?: { timeZone?: string }): string[] {
  const fields = cron.trim().split(/\s+/);
  if (fields.length !== 5 || !fields.every(f => /^[\d*,\-/]+$/.test(f)) ||
      !Number.isFinite(now.getTime()) || !Number.isInteger(count) || count < 1) return [];
  const [minute, hour, dom, month, dow] = fields as [string, string, string, string, string];
  if (count > 5) return [];
  const minutes = Array.from({ length: 60 }, (_, i) => i).filter(i => matchField(minute, i, 0, 59));
  const hours = Array.from({ length: 24 }, (_, i) => i).filter(i => matchField(hour, i, 0, 23));
  if (!minutes.length || !hours.length || !Array.from({ length: 12 }, (_, i) => i + 1).some(i => matchField(month, i, 1, 12))) return [];
  const timeZone = opts?.timeZone ?? resolveTimeZone().timeZone;
  const start = calendarFields(now, { timeZone });
  const result: number[] = [];
  // Five leap-day occurrences can span 20 years. For the API's count=5,
  // even impossible dates require only ~14,600 cheap calendar checks.
  const firstDay = Date.UTC(start.year, start.month - 1, start.day);
  const endDay = Date.UTC(start.year + Math.max(6, Math.min(count, 5) * 8), start.month - 1, start.day);
  for (let day = firstDay; day < endDay && result.length < count; day += 86_400_000) {
    const date = new Date(day);
    const mon = date.getUTCMonth() + 1, dateNum = date.getUTCDate();
    if (!matchField(month, mon, 1, 12)) continue;
    const weekday = date.getUTCDay();
    const domMatches = matchField(dom, dateNum, 1, 31);
    const dowMatches = matchField(dow.replace(/7/g, '0'), weekday, 0, 6);
    if (dom !== '*' && dow !== '*' ? !(domMatches || dowMatches) : !(domMatches && dowMatches)) continue;

    // UTC noon of this wall date and its neighbors cover ordinary DST folds/gaps.
    // Validate each projected instant with the runner's canonical cron matcher.
    const offsets = new Set<number>();
    for (const delta of [-12, 12, 36]) {
      const sample = day + delta * 3_600_000;
      const wall = calendarFields(new Date(sample), { timeZone });
      offsets.add((Date.UTC(wall.year, wall.month - 1, wall.day, wall.hour, wall.minute) - sample) / 60_000);
    }
    const candidates: number[] = [];
    for (const h of hours) for (const m of minutes) {
      const wallMs = day + h * 3_600_000 + m * 60_000;
      for (const offset of offsets) {
        const ms = wallMs - offset * 60_000;
        if (ms > now.getTime()) candidates.push(ms);
      }
    }
    candidates.sort((a, b) => a - b);
    for (const ms of candidates) {
      if (ms === result[result.length - 1]) continue;
      if (cronMatches(cron, new Date(ms), { timeZone })) result.push(ms);
      if (result.length === count) break;
    }
  }
  return result.map(ms => new Date(ms).toISOString());
}
