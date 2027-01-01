// What the person asked for in the chat («이 구조를 그려 줘») waits here until the sheet is open. The chat can stand in a frame of its own while the sheet opens
// in the whole window, so it lies in the storage of this tab. It is drawn once, and only while it is fresh.
const KEY = 'elanous.pwa.drawWish', FRESH_MS = 60_000; // not-policy: a sheet that did not open is not drawn on later
export function leaveWish(words: string): void {
  try { sessionStorage.setItem(KEY, JSON.stringify({ words, at: Date.now() })); } catch { /* no storage: the sheet opens empty and the person says it there */ }
}
export function takeWish(): string | undefined {
  try {
    const wish = JSON.parse(sessionStorage.getItem(KEY) ?? 'null') as { words?: unknown; at?: unknown } | null;
    sessionStorage.removeItem(KEY);
    return wish && typeof wish.words === 'string' && typeof wish.at === 'number' && Date.now() - wish.at < FRESH_MS ? wish.words : undefined;
  } catch { return undefined; }
}
