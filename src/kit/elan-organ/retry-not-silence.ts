import type { OrganUnit } from './tick.js';

/** Explain the backlog only when every unqueued unit is ineligible due to retry state. */
export function retryDecline(units: ReadonlyArray<readonly [string, OrganUnit]>, nowMs: number): string | null {
  if (!units.length || units.some(([, u]) => !u.retry || (!u.retry.blocked && !(Date.parse(u.retry.nextAt) > nowMs)))) return null;
  return units.map(([id, u]) => {
    const retry = u.retry!;
    return retry.blocked
      ? `${id}: blocked (${retry.reason}); ${retry.notification ? `owner decision ${retry.notification} pending` : 'deliver owner decision request'}`
      : `${id}: retry at ${retry.nextAt} (${retry.reason})`;
  }).join('; ');
}
