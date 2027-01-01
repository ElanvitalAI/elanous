// CHATS-READ-PLACE-FOLLOWS — where a person stopped in a chat, and what they have seen of it, for their next device. A message has no name that two
// devices share, so it is known by its number among what was said and by its first words. No React and no browser here: page, service and scene use it.
export interface Said { readonly role: string; readonly text: string }
/** One message: its number, and a short sum of its words that finds it again when the numbers moved. */
export interface SaidMark { readonly n: number; readonly key: string }
export interface ReadPlace {
  /** The last message the person has seen, on any device. */
  readonly last: SaidMark;
  /** The message at the top of the view and how much of it is above the view (0–1); null = the end of the chat. */
  readonly at: (SaidMark & { readonly into: number }) | null;
}
export type OpensAt = { readonly kind: 'end' } | { readonly kind: 'new'; readonly n: number } | { readonly kind: 'at'; readonly n: number; readonly into: number };

const KEY_CHARS = 400; // not-policy: enough words to tell two messages apart
export function saidKey({ role, text }: Said): string {
  let sum = 5381;
  for (const letter of text.trim().slice(0, KEY_CHARS)) sum = (Math.imul(sum, 33) ^ letter.codePointAt(0)!) >>> 0;
  return `${role === 'user' ? 'u' : 'a'}${sum.toString(36)}`;
}
export const saidMark = (said: readonly Said[], n: number): SaidMark => ({ n, key: saidKey(said[n]!) });

/** The message of a mark in this list: the one with the same words that is nearest to its number, else the one with its number. */
export function findSaid(said: readonly Said[], mark: SaidMark): number {
  for (let off = 0; off < said.length; off += 1) for (const n of off ? [mark.n - off, mark.n + off] : [mark.n]) if (said[n] && saidKey(said[n]) === mark.key) return n;
  return Math.max(0, Math.min(mark.n, said.length - 1));
}

/** Something new since the last look: there. Else where the person stopped; at the end, or never seen here, at the end. */
export function opensAt(said: readonly Said[], place: ReadPlace | null): OpensAt {
  if (!place || said.length === 0) return { kind: 'end' };
  const next = findSaid(said, place.last) + 1;
  if (next < said.length) return { kind: 'new', n: next };
  return place.at ? { kind: 'at', n: findSaid(said, place.at), into: place.at.into } : { kind: 'end' };
}

/** What a second look leaves: seen once stays seen, also when the person reads further up now. */
export const seenFurther = (before: ReadPlace | null, now: ReadPlace): ReadPlace => (before && before.last.n > now.last.n ? { ...now, last: before.last } : now);

const mark = (value: unknown): SaidMark | null => {
  const said = (value ?? null) as Partial<Record<keyof SaidMark, unknown>> | null;
  return said && Number.isInteger(said.n) && (said.n as number) >= 0 && typeof said.key === 'string' && /^[ua][0-9a-z]{1,8}$/.test(said.key) ? { n: said.n as number, key: said.key } : null;
};
export function parsePlace(value: unknown): ReadPlace | null {
  const said = (value ?? null) as { last?: unknown; at?: unknown } | null, last = mark(said?.last);
  if (!said || !last) return null;
  if (said.at === null) return { last, at: null };
  const at = mark(said.at), into = Number((said.at as { into?: unknown } | undefined)?.into);
  return at && into >= 0 && into <= 1 ? { last, at: { ...at, into } } : null;
}
