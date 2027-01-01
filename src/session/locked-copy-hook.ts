/** The locked copy follows the chats by itself: when an answer has ended, what is new goes up. While the switch is off this costs one comparison
 *  a message, and one look at the switch a minute: no request, no key, no chat is read. */
import { debug } from '../debug/log.js';
import { onMessageAppended } from './index.js';
import { isOwnChat } from './locked-copy-switch.js';

const QUIET_MS = 3_000; // not-policy: the store has no end mark of an answer; its parts come closer together than this
const LOOK_MS = 60_000; // not-policy: how late a switch turned by the command may be noticed here

let switched = 0;
/** The settings page turned the switch in this process: the next message looks at it at once. */
export function chatCopySwitched(): void { switched += 1; }

export interface ChatCopyHookDeps { readonly on: () => boolean; readonly round: () => Promise<unknown>; readonly quietMs?: number; readonly now?: () => number }

/** Once, where the service starts. A round takes every own chat that changed, so one timer is enough for all of them. */
export function wireChatCopy(deps: ChatCopyHookDeps): () => void {
  const now = deps.now ?? Date.now;
  // When it looked belongs to each wiring, like what it saw: a second one in the same process must not take the look for its own.
  let on = false, lookedAt = Number.NEGATIVE_INFINITY, known = switched, timer: ReturnType<typeof setTimeout> | undefined;
  const off = onMessageAppended((_id, _row, meta) => {
    if (now() - lookedAt >= LOOK_MS || known !== switched) { lookedAt = now(); known = switched; on = deps.on(); }
    if (!on || !isOwnChat(meta)) return;
    clearTimeout(timer);
    // wait-reason: an answer has no end mark in the store; the quiet after its last part is the end
    timer = setTimeout(() => { timer = undefined; void deps.round().catch((error) => debug.log('session.copy', 'failed', { why: error instanceof Error ? error.name : 'unknown' }, { level: 'warn' })); }, deps.quietMs ?? QUIET_MS);
    timer.unref?.();
  });
  return () => { off(); clearTimeout(timer); };
}
