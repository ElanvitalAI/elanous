// ONE-DOOR-FOR-NOTICES — which chat or room is open in front of a person right now. The open page says so (POST /v1/notices/here); it is
// kept in memory only: after a restart nobody is looking until a page speaks again.
import { noticePolicy } from './notice-policy.js';

const PAGES_MAX = 200; // not-policy: a bound on memory, not a rule a person feels
const pages = new Map<string, { places: readonly string[]; until: number }>();
const seen = new Map<string, number>();

/** No places = this page looks at nothing any more. `there` = false: it is open, but nobody has touched it for long, so what ended was not seen. */
export function pageLooksAt(page: string, places: readonly string[], now = Date.now(), there = true): void {
  const before = pages.get(page);
  pages.delete(page);
  // A page that says it leaves was there until now. A closed window says nothing: its last call does not get out any more.
  if (there) for (const at of new Set([...before?.places ?? [], ...places])) { seen.delete(at); seen.set(at, now); }
  while (seen.size > PAGES_MAX) seen.delete(seen.keys().next().value!);
  if (!places.length) return;
  pages.set(page, { places, until: now + noticePolicy().looking.stays_ms });
  if (pages.size > PAGES_MAX) pages.delete(pages.keys().next().value!);
}

export const isLookedAt = (place: string, now = Date.now()): boolean => [...pages.values()].some(page => page.until > now && page.places.includes(place));

/** Was somebody at `place` after `since`? */
export const wasSeenAfter = (place: string, since: number): boolean => (seen.get(place) ?? 0) > since;

export const chatPlace = (sessionId: string): string => `chat:${sessionId}`;
