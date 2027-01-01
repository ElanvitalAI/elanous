import { SIDE_CHAT_POLICY } from '../side-chat-pages';

/** Price questions need the page, rather than an uncertain video frame. */
export const asksPagePrice = (question: string): boolean => /\b(?:price|cost|how much)\b|가격|얼마|금액/i.test(question);
export async function withLivePage<T>(question: string, send: (pageText: string | null) => Promise<T>, read: () => Promise<string | null> = readLivePage): Promise<T | null> {
  const text = asksPagePrice(question) ? await read().catch(() => null) : null;
  if (asksPagePrice(question) && !text?.trim()) return null;
  return send(text);
}

let sequence = 0;
/** The desktop chooses the currently focused, eligible person tab. Failure never supplies stale text. */
export function readLivePage(): Promise<string | null> {
  if (typeof navigator === 'undefined' || !navigator.userAgent.includes('Electron/') || typeof window === 'undefined') return Promise.resolve(null);
  const id = ++sequence;
  return new Promise(resolve => {
    let settled = false;
    const finish = (text: string | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      window.removeEventListener('elanous:live-page', receive);
      resolve(text);
    };
    const receive = (event: Event) => {
      const reply = (event as CustomEvent).detail;
      if (reply?.id !== id) return;
      finish(typeof reply.text === 'string' && reply.text.trim() ? reply.text : null);
    };
    const timer = setTimeout(() => finish(null), SIDE_CHAT_POLICY.read_timeout_ms); // wait-reason: a closed desktop must not strand the question
    window.addEventListener('elanous:live-page', receive);
    try { window.open(`elanous://one-box/live-page?id=${id}`, '_blank'); } catch { finish(null); }
  });
}
