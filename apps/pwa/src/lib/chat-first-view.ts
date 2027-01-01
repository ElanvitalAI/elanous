// What a phone sees first on the chat page: the conversation, or the list of conversations when the person was in the list as they left.

export const LEFT_AT = 'elanous.chat.leftAt', IN_LIST = 'elanous.chat.leftInList';
/** Back within this time = the same thought goes on, so nothing on the screen changes. */
const SAME_THOUGHT_MS = 5 * 60_000; // not-policy: how a screen opens, no limit of a service

/** The page is left, or put away with the phone: from here the time counts. */
export function noteChatLeft(storage: Pick<Storage, 'setItem'>, inList: boolean, now = Date.now()): void {
  try { storage.setItem(LEFT_AT, String(now)); storage.setItem(IN_LIST, inList ? '1' : ''); } catch { /* the next start shows the conversation */ }
}

/** Away longer than one thought: which chat is the last one is asked again, as at a start. */
export function wasAway(storage: Pick<Storage, 'getItem'>, now = Date.now()): boolean {
  try { const left = Number(storage.getItem(LEFT_AT)); return left > 0 && now - left > SAME_THOUGHT_MS; } catch { return false; }
}

/** An address that names a conversation or carries something for it shows the conversation. `list=1` is also how the phone app starts (`starts`),
 *  and a start shows a conversation too, unless the person left from the list. With both, the named conversation wins. */
export function opensWithList(search: string, storage: Pick<Storage, 'getItem'>, starts = false): boolean {
  const asked = new URLSearchParams(search);
  const list = asked.get('list') === '1';
  for (const name of ['embed', 'desktop', 'theme', 'mode', 'list']) asked.delete(name);
  if ([...asked].length > 0) return false;
  if (list && !starts) return true;
  try { return storage.getItem(IN_LIST) === '1'; } catch { return false; }
}
