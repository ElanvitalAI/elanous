// OUTSIDE-TERMINAL-TOLD — somebody opened this person's terminal from a computer outside: they hear it, also when it was not them.
// The end of a line takes nothing back: what was opened and closed in the night is told in the morning.
import { noticeDoor, noticeHappened } from '../notices/notice-door.js';

export const OUTSIDE_PAGE = '/app/outside/';
/** Right after a right finger, never for a line that comes back. `computer` is a short plain line like «Windows · Chrome»; the locked phone shows not even that. */
export function outsideOpened(session: { readonly id: string; readonly computer: string }): void {
  let phone = false;
  try { phone = noticeDoor().phonesHere() > 0; } catch { /* the list still has it */ }
  // Whoever sits at the computer at home need not be the person: the phone is called when there is one.
  noticeHappened({ key: `outside-${session.id}`, kind: 'outside_opened', place: 'outside-terminal', url: OUTSIDE_PAGE, name: session.computer, ...(phone ? { only: 'phone' as const } : {}) });
}
