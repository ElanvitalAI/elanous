// The daemon's time limits are independent of work running on the page.
export type WatchDeadline = 'page-gone' | 'not-watched' | 'quiet';
export function watchDeadline(input: {
  now: number; lastBeat: number; startedAt: number; lastWord: number; watched: boolean;
  pageGoneS: number; watchMustOpenS: number; quietEndS: number;
}): WatchDeadline | null {
  const elapsed = (at: number): number => (input.now - at) / 1000; // not-policy: milliseconds per second
  if (elapsed(input.lastBeat) >= input.pageGoneS) return 'page-gone';
  if (!input.watched && elapsed(input.startedAt) >= input.watchMustOpenS) return 'not-watched';
  if (elapsed(input.lastWord) >= input.quietEndS) return 'quiet';
  return null;
}
