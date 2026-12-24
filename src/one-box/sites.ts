// Local site ranking shared by every one-box surface.

export interface SuggestSource { readonly url: string; readonly title: string; readonly at?: number }
export interface Suggestion { readonly url: string; readonly title: string; readonly kind: 'bookmark' | 'history' }

/** The host + path a person types («github.com/foo»), without scheme and «www.». */
export function bareUrl(url: string): string {
  return url.replace(/^[a-z][a-z0-9+.-]*:\/\//i, '').replace(/^www\./i, '').replace(/\/$/, '');
}

/**
 * Rank pages for `query`: a page whose address starts with what was typed first, then an address substring,
 * then a title-word prefix and other matches; bookmarks before history at the same rank, newer before older. One row per address.
 */
export function addressSuggestions(query: string, history: readonly SuggestSource[], bookmarks: readonly SuggestSource[], max: number): Suggestion[] {
  const q = query.trim().toLowerCase();
  if (!q || max <= 0) return [];
  const words = q.split(/\s+/).filter(Boolean);
  const scored = new Map<string, { s: Suggestion; score: number; at: number }>();
  const consider = (src: SuggestSource, kind: Suggestion['kind']) => {
    if (!/^https?:/i.test(src.url)) return;
    const addr = bareUrl(src.url).toLowerCase();
    const title = src.title.toLowerCase();
    const hay = `${addr} ${title}`;
    if (!words.every((w) => hay.includes(w))) return;
    let score = 1;
    if (addr.startsWith(q)) score = 4;
    // Anywhere in the address («hub» → github.com) ranks above a title word.
    else if (addr.includes(q)) score = 3;
    else if (title.split(/\s+/).some((w) => w.startsWith(words[0]!))) score = 2;
    if (kind === 'bookmark') score += 0.5;
    const prev = scored.get(src.url);
    if (!prev || prev.score < score) scored.set(src.url, { s: { url: src.url, title: src.title, kind }, score, at: src.at ?? 0 });
  };
  for (const b of bookmarks) consider(b, 'bookmark');
  for (const h of history) consider(h, 'history');
  return [...scored.values()].sort((a, b) => b.score - a.score || b.at - a.at).slice(0, max).map((x) => x.s);
}
