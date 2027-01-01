import { farmPolicy } from '../office-qa/farm.js';

/** Facts recorded when the clone was created, not facts about the current base VM. */
export type BaseProvenance = { name: string; id: string; date: string; windowsBuild: string };

/** Unknown or future dates must not be classified as young. */
export function baseAge(date: string, now: number) {
  const at = date === 'unknown' ? NaN : Date.parse(date);
  let maxAge: number;
  try { maxAge = farmPolicy().maxAge; } catch { return { status: 'unknown' }; }
  if (!Number.isFinite(at) || !Number.isFinite(now) || at > now) return { status: 'unknown' };
  return now - at > maxAge
    ? { status: 'old', nextStep: 'Prepare a replacement with eln land carrier prepare; retain the old snapshot.' }
    : { status: 'within-policy' };
}
