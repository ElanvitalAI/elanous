// STOP-KEEPS-THE-WAITING-MESSAGES — the messages that waited when the person pressed Stop. The service keeps the list
// (src/acp/held-messages.ts), so every window shows it, also after a restart. Without the service the page keeps its own for this tab.
import type { ChatQueueEntry } from './chat-queue';

export interface HeldChat { id: string; text: string; at: number }
interface Line { send(method: string, params: unknown): Promise<unknown> }
const METHOD = 'elanous/chat/held';

const heldIn = (answer: unknown): HeldChat[] | null => {
  const rows = (answer as { held?: unknown } | null | undefined)?.held;
  return Array.isArray(rows) ? rows as HeldChat[] : null;
};

/** The list in a word of the service about this conversation, or null when the word is about something else. */
export function heldOfFrame(frame: unknown, sessionId: string): HeldChat[] | null {
  const params = (frame as { params?: { sessionId?: string; update?: { _meta?: { elanousTurn?: { phase?: string; held?: unknown } } } } }).params;
  const turn = params?.update?._meta?.elanousTurn;
  return params?.sessionId === sessionId && turn?.phase === 'held' ? heldIn(turn) : null;
}

export const readHeldChats = async (line: Line, sessionId: string): Promise<HeldChat[] | null> => heldIn(await line.send(METHOD, { sessionId, action: 'list' }));
export const removeHeldChats = async (line: Line, sessionId: string, ids: readonly string[]): Promise<HeldChat[] | null> => heldIn(await line.send(METHOD, { sessionId, action: 'remove', ids }));

/** The id of a message that the page hands over: the same each time, so a list that arrived although its answer was lost does not hold
 *  the message twice. */
export const heldKey = (entry: ChatQueueEntry): string => entry.sendId ?? `page-${entry.typedAt ?? 0}-${entry.id}`;
/** Give the service what the page holds. `taken`: the ids that the page can let go. */
export async function handOverHeld(line: Line, sessionId: string, queue: readonly ChatQueueEntry[]): Promise<{ held: HeldChat[]; taken: string[] } | null> {
  const mine = queue.filter((entry) => entry.held);
  if (!mine.length) return null;
  const sent = Date.now();
  const held = heldIn(await line.send(METHOD, { sessionId, action: 'add', messages: mine.map((entry) => ({ id: heldKey(entry), text: entry.text, ...(entry.typedAt === undefined ? {} : { typed: { at: entry.typedAt, sent } }) })) }));
  return held && { held, taken: mine.map(heldKey) };
}

const place = (sessionId: string): string => `elanous.chat.held.${sessionId}`;
/** What this tab still holds itself, so that a reload does not lose it. One that was pressed «Send» on stays until it has gone out. */
export function keepHeldHere(sessionId: string | null, queue: readonly ChatQueueEntry[]): void {
  if (!sessionId || typeof window === 'undefined') return;
  const mine = queue.flatMap((entry) => entry.held ? [entry] : entry.was ? [entry.was] : []);
  try {
    if (mine.length) window.sessionStorage.setItem(place(sessionId), JSON.stringify(mine));
    else window.sessionStorage.removeItem(place(sessionId));
  } catch { /* no storage: the messages stay on this page */ }
}
export function heldHere(sessionId: string | null): ChatQueueEntry[] {
  if (!sessionId || typeof window === 'undefined') return [];
  try {
    const rows: unknown = JSON.parse(window.sessionStorage.getItem(place(sessionId)) ?? '[]');
    return Array.isArray(rows) ? rows.filter((row): row is ChatQueueEntry => typeof (row as ChatQueueEntry | null)?.text === 'string') : [];
  } catch { return []; }
}
