import { parse } from 'yaml';
import policy from '../../../../graphs/policies/side-chat.yaml';
import { maskSecrets, type LocalNote } from './local-note-attach';
import type { ChatPage } from '../../../../src/one-box/chat';
export const SIDE_CHAT_POLICY = (typeof policy === 'string' ? parse(policy) : policy) as {
  slash_max: number; pages_max: number; chips_max: number; read_timeout_ms: number; file_debounce_ms: number; file_snapshot_max: number;
};
/** Why the browser did not read a picked page, in the words the person sees. */
const REFUSALS: Readonly<Record<string, string>> = {
  changed: 'The page has moved on. Pick it again.',
  closed: 'Its tab is closed or asleep. Open it and pick it again.',
  protected: 'Bank pages and pages with a saved password are never read.',
  'sign-in': 'Sign-in pages are never read.',
  payment: 'Payment pages are never read.',
  unreadable: 'It could not be read.',
};
export class PageRefused extends Error {
  constructor(readonly page: ChatPage, readonly why: string) { super(why); }
}
/** What goes along with a message besides its words. */
export interface SentAlong { readonly pages?: readonly LocalNote[]; /** The words are for the AI as they stand, also when they begin with a slash. */ readonly literal?: boolean }
let noteSequence = 0;
/** The same kind of attachment that «Send Page to Chat» makes: its name is shown under the message, its text goes to the AI. */
function pageNote(page: ChatPage, text: string): LocalNote {
  return { text, meta: { id: `local-page-${Date.now().toString(36)}-${++noteSequence}`, filename: `${maskSecrets(page.title).replace(/\s+/g, ' ').trim()} · ${new URL(page.url).hostname}`,
    mediaType: 'text/plain', size: new TextEncoder().encode(text).length, downloadUrl: '' } };
}
let sequence = 0;
/** No draft goes across this bridge. The native host resolves every selected address against its own snapshot again. */
export function readPickedPages(pages: readonly ChatPage[]): Promise<LocalNote[]> {
  if (!navigator.userAgent.includes('Electron/')) return Promise.reject(new Error('Page unavailable'));
  const id = ++sequence;
  return new Promise((resolve, reject) => {
    const finish = (texts?: string[], refusal?: PageRefused) => {
      clearTimeout(timer); window.removeEventListener('elanous:side-chat-pages', receive);
      if (texts) resolve(texts.map((text, index) => pageNote(pages[index]!, text))); else reject(refusal ?? new Error('Page unavailable'));
    };
    const receive = (event: Event) => {
      const reply = (event as CustomEvent).detail;
      if (reply?.id !== id) return;
      if (Array.isArray(reply.texts) && reply.texts.length === pages.length && reply.texts.every((text: unknown) => typeof text === 'string')) finish(reply.texts);
      else {
        const page = pages[reply.refused?.index];
        finish(undefined, page && new PageRefused(page, REFUSALS[reply.refused.reason] ?? REFUSALS.unreadable!));
      }
    };
    const timer = setTimeout(() => finish(), SIDE_CHAT_POLICY.read_timeout_ms); // A closed tab or native window must not strand the draft in a pending send.
    window.addEventListener('elanous:side-chat-pages', receive);
    window.open(`elanous://one-box/read-pages?id=${id}&pages=${encodeURIComponent(JSON.stringify(pages.map(page => ({ id: page.id, url: page.url }))))}`, '_blank');
  });
}
