// Local-only candidates from a person's typed edits. Never stores the sentence or changes chat memory.
export interface NameStorage { getItem(key: string): string | null; setItem(key: string, value: string): void; removeItem?(key: string): void }
const KEY = 'live-eyes.corrected-words.v1';
const MOST = 100; // not-policy: bound the local list and its storage cost

type Row = { word: string; count: number };
function rows(storage: NameStorage): Row[] {
  const raw = storage.getItem(KEY);
  if (raw === null) return [];
  const parsed: unknown = JSON.parse(raw);
  if (!Array.isArray(parsed) || parsed.some((r) => !r || typeof r.word !== 'string' || !Number.isSafeInteger(r.count) || r.count < 1)) throw new Error('Invalid local corrections');
  return parsed as Row[];
}

/** Only an unambiguous one-word edit is learned; punctuation, numbers and sentences are not recorded. */
export function rememberCorrection(storage: NameStorage, before: string, after: string): void {
  const a = before.trim().split(/\s+/u), b = after.trim().split(/\s+/u);
  if (a.length !== b.length) return;
  const changed = a.flatMap((word, i) => word === b[i] ? [] : [i]);
  if (changed.length !== 1) return;
  const word = b[changed[0]!]!;
  if (!/^\p{L}{2,32}$/u.test(word)) return; // not-policy: a bounded single word, not an address, number or typical key
  const list = rows(storage), previous = list.find((row) => row.word === word);
  const next = [{ word, count: Math.min(2, (previous?.count ?? 0) + 1) }, ...list.filter((row) => row.word !== word)].slice(0, MOST);
  storage.setItem(KEY, JSON.stringify(next));
}

export function correctedNames(storage: NameStorage): string[] {
  return rows(storage).filter((row) => row.count >= 2).map((row) => row.word);
}
