// Guest state must be read at the action boundary, not inferred from a session's
// earlier authorization. An unreadable setting is not permission to act.
import { guestsNow } from '../device-door/can-do.js';

export function guestAllowsHand(root: string): boolean {
  return guestsNow(root) === 'none';
}
