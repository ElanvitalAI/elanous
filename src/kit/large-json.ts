// LARGE-FILE-LETS-GO — what reading a file of 100 MB leaves behind.
//
// S: the fleet's ledger is 111 MB, and a node reads it some ten times in one pass (12-25 14:24: a refill held 4.9–5.6 GB for minutes while it
//    only waited, idle-with-work-wake 2–2.5 GB). C: one read makes the text and the object, some 400 MB, and nothing keeps them — but the
//    collector does not count the text, so it does not come by itself, and a process that waits after its reads keeps it all.
// Q: how is one read given back before the next? A: ask for the collection when a read or a write of this size is over.
import { readFileSync } from 'node:fs';

/** Below this what is left behind does not matter, and a collection would only cost time. */
const LARGE = 8_000_000; // not-policy: characters · a collection takes some 0.05–0.15 s, a read of this size as long

/** Collect now when the text that was just read or written was a large one. Call it where nothing holds the text any more. */
export function letGo(characters: number): void {
  if (characters >= LARGE) Bun.gc(true);
}

/** `JSON.parse(readFileSync(path, 'utf8'))`, and the text is given back. Throws as they do. */
export function readLargeJson<T = any>(path: string, seen?: (text: string) => void): T {
  let size = 0;
  const parse = (): T => { const text = readFileSync(path, 'utf8'); size = text.length; seen?.(text); return JSON.parse(text) as T; };
  const value = parse();
  letGo(size);
  return value;
}
