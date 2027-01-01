// An answer that is asked many times a second is news only when it changes: the brain relay wrote the same path 58,000 times an hour (12-29).
import { debug } from './log.js';

const last = new Map<string, string>();
const PLACES_MAX = 1_000;   // not-policy: far above the roots one process ever asks about; past it each is written once more

/** Writes the event when its data differs from what this process wrote last for the same `place`. The first answer is always written. */
export function logWhenChanged(category: string, event: string, place: string, data: Record<string, unknown>): void {
  const key = `${category}\0${event}\0${place}`, now = JSON.stringify(data);
  if (last.get(key) === now) return;
  debug.log(category, event, data);
  if (!debug.isAnySinkEnabled()) return;   // nobody heard it: say it again when somebody listens
  if (last.size >= PLACES_MAX) last.clear();
  last.set(key, now);
}
