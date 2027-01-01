// The words a person is still writing stay in the chat they were written in, on this device. The box holds the words of one chat (the key the
// desktop app takes along when its service moves); `of` names that chat, and what was begun in another one waits under that chat's id.
import { clearSnapshot, loadSnapshot, saveSnapshot, snapshotKey } from './snapshot';

const BOX = snapshotKey('chatInput'), OF = snapshotKey('chatInput', 'of');
const own = (chat: string): string => snapshotKey('chatInput', `chat.${chat}`);
const words = (key: string): string => { const text = loadSnapshot<unknown>(key); return typeof text === 'string' ? text : ''; };
const keep = (key: string, text: string): void => { if (text) saveSnapshot(key, text); else clearSnapshot(key); };

/** What the box begins with: never the words of another chat. Before it is known which chat opens (`chat` empty), what stands there. */
export function draftAtFirst(chat: string): string {
  const of = words(OF);
  return !chat || !of || of === chat ? words(BOX) : '';
}

/** `chat` is in sight now: the box's words go back to the chat they belong to, and those of `chat` come. Null: they are in the box already. */
export function openDraft(chat: string): string | null {
  const of = words(OF);
  if (!chat || of === chat) return null;
  if (of) { keep(own(of), words(BOX)); keep(BOX, words(own(chat))); clearSnapshot(own(chat)); }
  saveSnapshot(OF, chat);
  return words(BOX);
}

/** `chat` goes out of sight: its last letters too, which the pause while writing has not kept yet (`kept`). Words that
 *  somebody else put there meanwhile stay: a message that waits for its photo. */
export function leaveDraft(chat: string, kept: string, text: string): void { if (chat && words(OF) === chat && words(BOX) === kept) keep(BOX, text); }

/** The service gave the chat another id: the words go along. */
export function takeDraftAlong(from: string, to: string): void {
  if (words(OF) === from) saveSnapshot(OF, to);
  keep(own(to), words(own(from)) || words(own(to))); clearSnapshot(own(from));
}
