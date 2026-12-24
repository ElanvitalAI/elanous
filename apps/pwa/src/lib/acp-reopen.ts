import { classifyAcpFailure, reconnectDelayMs } from '@/components/terminal/acp-failure';
import { debugLog } from './debug';
import type { ChatMessage } from './chat-runtime';
import type { AcpConnection } from './daemon-client';

/** CHAT-RECONNECTS-ITSELF — calls `reopen` once after this connection is lost: after a growing delay, or as soon as the person
 *  comes back to the page or the network returns. A refused token is not tried again by itself. Returns how to stop watching. */
export function reopenWhenLost(acp: AcpConnection, attempt: number, reopen: () => void): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let lost = false;
  let done = false;
  const go = (why: string): void => {
    if (done || !lost) return;
    done = true;
    debugLog('webterm.chat.acp.reopen', { why, attempt });
    reopen();
  };
  const onVisible = (): void => { if (document.visibilityState !== 'hidden') go('visible'); };
  const onOnline = (): void => go('online');
  if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onVisible);
  if (typeof window !== 'undefined') window.addEventListener('online', onOnline);
  const offState = typeof acp.onState === 'function' ? acp.onState((state, error) => {
    if (lost || (state !== 'CLOSED' && state !== 'FAILED')) return;
    lost = true;
    if (classifyAcpFailure(error?.message) === 'transient') timer = setTimeout(() => go('delay'), reconnectDelayMs(attempt));
  }) : () => {};
  return () => {
    done = true;
    clearTimeout(timer);
    offState();
    if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVisible);
    if (typeof window !== 'undefined') window.removeEventListener('online', onOnline);
  };
}

/** What was said while the page had no connection, added to what it shows: each message once, in its place.
 *  `stored` is the whole conversation; `cutOff` is the bubble whose answer the lost connection cut off. */
export function catchUpMessages(shown: ChatMessage[], stored: ChatMessage[], cutOff: string | null): ChatMessage[] {
  const isQuestion = (m: ChatMessage, text: string): boolean => m.role === 'user' && m.text.trim() === text;
  const nextQuestion = (list: ChatMessage[], after: number): number => list.findIndex((m, i) => i > after && m.role === 'user');
  // The last question on the page that the store has too. The same words may be asked again: the n-th here is the n-th there.
  let at = shown.length - 1;
  let from = -1;
  for (; at >= 0; at--) {
    if (shown[at]!.role !== 'user') continue;
    const text = shown[at]!.text.trim();
    const nth = shown.slice(0, at + 1).filter((m) => isQuestion(m, text)).length;
    from = stored.map((m, i) => (isQuestion(m, text) ? i : -1)).filter((i) => i >= 0)[nth - 1] ?? -1;
    if (from >= 0) break;
  }
  const cut = shown.findIndex((m) => m.id === cutOff);
  // A question with files is stored in other words. The one whose answer was cut off is then the next one in the store.
  const asked = nextQuestion(shown, at);
  if (asked >= 0 && cut > asked && nextQuestion(shown, asked) < 0 && (from >= 0 || at < 0)) {
    const there = nextQuestion(stored, from);
    if (there >= 0) { at = asked; from = there; }
  }
  if (from < 0) return shown.length === 0 ? stored : shown;
  const next = shown.findIndex((m, i) => i > at && (m.role === 'user' || (m.role === 'assistant' && m.streaming === true)));
  const end = next < 0 ? shown.length : next;
  const here = shown.slice(at + 1, end);
  const answered = here.some((m) => m.role === 'assistant' && !m.incomplete);
  const later = nextQuestion(stored, from);
  const missed = stored.slice(answered ? (later < 0 ? stored.length : later) : from + 1);
  if (missed.length === 0) return shown;
  // The store has this answer: what the page has of it, cut off, stopped or recovered, is the same answer.
  const kept = missed[0]!.role === 'user' ? here : here.filter((m) => !m.incomplete);
  return [...shown.slice(0, at + 1), ...kept, ...missed, ...shown.slice(end)];
}
