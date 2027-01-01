// CHATS-LAST-CHAT-OPENS — which chat stands there when Elanous is opened from the start: the one the person looked at last, on whichever device, if
// that was a short while ago; else an empty new one. Only at the start, and only when the address asks for nothing itself: a notice, a share, a link
// or a project always wins. A page that is loaded again, or left and entered again, is no start, unless the person was away longer than one thought:
// a phone ends a page that is out of sight and loads it again later.
import { LEFT_AT, wasAway } from './chat-first-view';

const BEGUN = 'elanous.chat.begun';
const QUIET = 'elanous.daemon.sessionId.atStart';
/** How the page looks, not what it shows. `list=1` is how the phone app opens it. */
const LOOKS = ['embed', 'desktop', 'theme', 'mode', 'list'];
const PATIENCE_MS = 1_500; // not-policy: how a screen opens; a slower computer shows the chat this device had last

export function isChatStart(place: Pick<Location, 'pathname' | 'search' | 'hash'>, storage: Pick<Storage, 'getItem' | 'setItem'>, away = false): boolean {
  try {
    if (storage.getItem(BEGUN) && !away) return false;
    storage.setItem(BEGUN, '1');
  } catch { return false; }
  const asked = new URLSearchParams(place.search);
  for (const name of LOOKS) asked.delete(name);
  return /\/chat\/?$/.test(place.pathname) && [...asked].length === 0 && !place.hash;
}

/** Coming back to a chat that stands there already: any touch means the person reads on, and nothing moves. */
export const READS_ON = ['keydown', 'pointerdown', 'touchstart', 'wheel'];

let start: boolean | undefined;
/** Whether this page is such a start. Asked once per page, and over as soon as its chat is chosen. */
export function chatStarts(): boolean {
  if (typeof window === 'undefined' || !window.location) return false;
  try { return start ??= isChatStart(window.location, window.sessionStorage, wasAway(window.localStorage)); } catch { return start = false; }
}
export function chatStarted(): void {
  // The phone app's `list=1` is answered. If the phone ends this page and loads it again, the person comes back to the chat and not to the list.
  if (start && window.location.search.includes('list=')) {
    const query = new URLSearchParams(window.location.search); query.delete('list');
    window.history.replaceState(window.history.state, '', `${window.location.pathname}${query.size ? `?${query}` : ''}`);
  }
  start = false;
}

/** The last chat; null = none a short while ago; undefined = the computer did not say in time, or does not know the question. */
export async function lastChat(ask: (path: string) => Promise<Response>, writes: readonly string[] = ['keydown']): Promise<string | null | undefined> {
  let over: ReturnType<typeof setTimeout> | undefined, stop = (): void => undefined;
  // wait-reason: the person looks at an empty page meanwhile; who begins to write does not wait either
  const late = new Promise<undefined>((done) => { stop = () => done(undefined); over = setTimeout(stop, PATIENCE_MS); });
  for (const type of writes) globalThis.document?.addEventListener?.(type, stop, { passive: true });
  const said = (async () => {
    const answer = await ask('/v1/sessions/store?last=1');
    const { last } = (answer.ok ? await answer.json() : {}) as { last?: unknown };
    return last === null || (typeof last === 'string' && last) ? last : undefined;
  })().catch(() => undefined);
  try { return await Promise.race([said, late]); } finally { clearTimeout(over); for (const type of writes) globalThis.document?.removeEventListener?.(type, stop); }
}

/** The other pages of this browser follow when a person changes the chat; a page that only opens takes none of them along. */
export function noteStart(id: string): void { try { localStorage.setItem(QUIET, id); } catch { /* the others follow */ } }
/** A person chose a chat: the others follow again, also to the chat of the start, and the page that shows it next does not ask for the last one. */
export function chatChosen(storage: Pick<Storage, 'getItem' | 'setItem'>): void {
  try { for (const mark of [QUIET, LEFT_AT]) if (storage.getItem(mark)) storage.setItem(mark, ''); } catch { /* nothing was marked */ }
}
export function onlyStarted(id: string | null): boolean { try { return !!id && localStorage.getItem(QUIET) === id; } catch { return false; } }
