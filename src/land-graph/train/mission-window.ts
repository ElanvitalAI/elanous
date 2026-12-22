import type { Car, LandTrainPolicy } from './plan.js';

/** UTC minute slots are policy; null means the current minute is open. No sleeping in a graph worker. */
export function missionLandingWait(cars: readonly Car[], policy: LandTrainPolicy, now: number): number | null {
  const minutes = policy.missionLandingMinutes;
  if (!cars.some(car => car.missionCell) || !minutes) return null;
  const date = new Date(now);
  if (minutes.includes(date.getUTCMinutes())) return null;
  date.setUTCSeconds(0, 0);
  const next = minutes.find(minute => minute > date.getUTCMinutes());
  if (next === undefined) date.setUTCHours(date.getUTCHours() + 1, minutes[0]!);
  else date.setUTCMinutes(next);
  return date.getTime();
}
