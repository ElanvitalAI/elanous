import type { RuleMore } from './late.js';

const TWO_DAYS_MS = 2 * 86_400_000; // not-policy: at most two days ahead to allow any phone timezone and DST

/** Local midnight after `now` in the caller's timezone. */
export function nextMidnight(now: number): number {
  const d = new Date(now);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1, 0, 0, 0, 0).getTime();
}

/** Whether a rule is currently resting until a future midnight. */
export const isResting = (more: RuleMore, now: number): boolean => typeof more.restUntil === 'number' && more.restUntil > now;

/** Validate a rest-until timestamp from the phone, or default to local midnight after `now`. */
export function checkRestUntil(value: unknown, now: number): number {
  if (value === undefined) return nextMidnight(now);
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= now || value > now + TWO_DAYS_MS) throw new Error('more');
  return value;
}

export const restWords = Object.freeze({ restToday: '오늘만 쉬기', backAtMidnight: '내일 0시부터 다시' });
