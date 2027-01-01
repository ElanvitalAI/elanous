import { classifyAcpFailure, reconnectDelayMs } from '@/components/terminal/acp-failure';
import { debugLog } from './debug';
import { RECONNECT_NOW } from './phone-diary';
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
  // Asked for from the computer: also a line that only looks alive.
  const onAsked = (): void => { lost = true; go('asked'); };
  if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onVisible);
  if (typeof window !== 'undefined') { window.addEventListener('online', onOnline); window.addEventListener(RECONNECT_NOW, onAsked); }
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
    if (typeof window !== 'undefined') { window.removeEventListener('online', onOnline); window.removeEventListener(RECONNECT_NOW, onAsked); }
  };
}

/** Why a cut-off answer ended: the line, not the AI. Said by this page only; the service never sends it. */
export const LINE_LOST = 'line-lost';

/** An own answer whose line was lost waits here for the next one, for as long as the person stays in this chat: the service goes on
 *  with the answer meanwhile. `onStillLost`: the first new try failed too, so the page says that it is waiting. */
export async function lineBack(opts: { open: () => AcpConnection; sessionId: string; signal?: AbortSignal; left: () => boolean; onStillLost: () => void }): Promise<AcpConnection> {
  const stopped = (): boolean => opts.signal?.aborted === true || opts.left();
  for (let attempt = 0; ; attempt += 1) {
    const line = opts.open();
    const session = await line.ready;
    if (session === opts.sessionId && !stopped()) return line;
    if (stopped()) { line.close(); throw new Error('The chat was left before its connection was back'); }
    if (session) { line.close(); throw new Error('Chat session changed while reconnecting'); }
    if (attempt === 0) opts.onStillLost();
    let refused = false;
    line.onState((_state, error) => { refused = classifyAcpFailure(error?.message) === 'auth'; })();
    if (!refused) await new Promise<void>((resolve) => {
      const stop = reopenWhenLost(line, attempt, () => done());
      const done = (): void => { stop(); opts.signal?.removeEventListener('abort', done); resolve(); };
      opts.signal?.addEventListener('abort', done, { once: true });
    });
    line.close();
    if (refused) throw new Error('The service did not accept this page');
    if (stopped()) throw new Error('The chat was left before its connection was back');
  }
}

/** What was said while the page had no connection, added to what it shows: each message once, in its place.
 *  `stored` is the whole conversation; `cutOff` is the bubble whose answer the lost connection cut off. `waits`: this page asked its
 *  own question again and gets that answer itself, so the store's copy of it is not added beside it. */
export function catchUpMessages(shown: ChatMessage[], stored: ChatMessage[], cutOff: string | null, waits = false): ChatMessage[] {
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
  const own = waits && next === at + 1 && shown[next]!.role === 'assistant';
  const end = next < 0 ? shown.length : own ? next + 1 : next;
  const here = shown.slice(at + 1, end);
  const answered = own || here.some((m) => m.role === 'assistant' && !m.incomplete);
  const later = nextQuestion(stored, from);
  const missed = stored.slice(answered ? (later < 0 ? stored.length : later) : from + 1);
  if (missed.length === 0) return shown;
  // The store has this answer: what the page has of it, cut off, stopped or recovered, is the same answer.
  const kept = missed[0]!.role === 'user' ? here : here.filter((m) => !m.incomplete);
  return [...shown.slice(0, at + 1), ...kept, ...missed, ...shown.slice(end)];
}

/** The stored conversation put into a chat that was just opened. An answer that is being written elsewhere (a picture shared from the
 *  phone, another window) may already stand here, or be done, before the store has answered: it goes under the history and not in
 *  its place. Something the person said here meanwhile means the page has its own talk: then it stays as it is. */
export function putHistoryBefore(shown: ChatMessage[], stored: ChatMessage[], sideAnswers: ChatMessage[] = []): ChatMessage[] {
  const observed = (m: ChatMessage): boolean => /^m-(acp|obs|auto)-/.test(m.id);
  if (shown.some((m) => !m.id.startsWith('m-card-resume-') && !m.id.startsWith('m-browser-rfp-') && !observed(m) && !m.halfAnswer)) return shown;
  const last = (role: ChatMessage['role']): ChatMessage | undefined => role === 'assistant' ? stored[stored.length - 1] : stored.filter((m) => m.role === role).pop();
  const words = (m: ChatMessage): string => (m.text || (m.blocks ?? []).flatMap((b) => (b.kind === 'text' ? [b.text] : [])).join('')).trim();
  const inStore = (m: ChatMessage): boolean => m.halfAnswer ? stored.some((row) => row.halfAnswer?.turnId === m.halfAnswer!.turnId)
    : observed(m) && !m.streaming && last(m.role)?.role === m.role && words(m) === words(last(m.role)!);
  return [...stored, ...sideAnswers, ...shown.filter((m) => !inStore(m))];
}
