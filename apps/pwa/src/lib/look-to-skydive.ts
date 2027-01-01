// LOOK-AT-THIS → SKYDIVE — «Shall I do it for you?». This file only decides whether to offer it and carries the sentence to the chat. Everything
// after that is Skydive's own door (chat-screen-entry.ts): its card, its yes, its stop, its switch in Settings.
import { parseFillRequest, parseNotepadRequest, SCREEN_PREFIX } from './chat-screen-gate';

/** The door types, saves and fills tables in these, on Windows only (src/rtcu/screen-entry.ts). Any other sentence or window gets no offer. */
export function screenEntryFor(said: string, windowName: string): string | null {
  if (!/^win/i.test(navigator.platform)) return null;
  const say = said.trim();
  if (/메모장|\bnotepad\b/i.test(windowName)) {
    const plan = parseNotepadRequest(/메모장|\bnotepad\b/i.test(say) ? say : `메모장에 ${say}`);
    return plan ? `${SCREEN_PREFIX} ${plan.app}: ${plan.say}` : null;
  }
  if (/엑셀|\bexcel\b/i.test(windowName)) {
    const plan = parseFillRequest(/엑셀|\bexcel\b/i.test(say) ? say : `엑셀에 ${say}`);
    return plan ? `${SCREEN_PREFIX} ${plan.app}: ${plan.say}` : null;
  }
  return null;
}

let waiting: { line: string; request?: string } | null = null;
const HANDED = 'elanous:look-do';
/** The open chat takes the line at once; a chat that is just being opened takes it when it is there. */
export function handToSkydive(line: string, request?: string): void { waiting = { line, request }; window.dispatchEvent(new Event(HANDED)); }
/** For the chat: takes the waiting line once. */
export function takeFromLook(take: (line: string, request?: string) => void): () => void {
  const now = (): void => { const item = waiting; if (!item) return; waiting = null; take(item.line, item.request); };
  now();
  window.addEventListener(HANDED, now);
  return () => window.removeEventListener(HANDED, now);
}
