import { forkSession } from './daemon-session';
import { NEW_CHAT_EVENT } from './desktop-space';

/** The one way to a new chat, for every button that offers it: the chat comes into sight and takes a new id. The chat that was
 *  open keeps its unsent words and its running answer. Returns the new id. */
export function startNewChat(choose: (id: string) => void): string {
  window.dispatchEvent(new Event(NEW_CHAT_EVENT));
  const id = forkSession();
  choose(id);
  return id;
}
