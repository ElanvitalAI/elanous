import { chosenActions } from '../actions/chosen.js';
import { noticeDoor } from '../notices/notice-door.js';

/** Only counts and explicitly selected action metadata cross this boundary. */
export function glance(root: string, lang: 'ko' | 'en') {
  let waits: number | undefined;
  try { waits = noticeDoor().waitingForGlance(); } catch { /* An unavailable source is not zero. */ }
  const at = Date.now();
  // wait-reason: widgets need an advisory retry even without a change notification.
  const next = at + 60_000; // not-policy: advisory refresh interval in milliseconds
  // The running-list source is not shipped yet; do not fabricate a zero.
  return { ...(waits === undefined ? {} : { waits }), actions: chosenActions(root, lang), at, next };
}
