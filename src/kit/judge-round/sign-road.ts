/** One round's slow sign-road reads.  The key is the product identity the read answers, so
 * cells that cite the same PR/head/host share the answer without changing the decision. */
export interface RoundReadMemo<T> {
  read(key: string, producer: () => T): T;
  has(key: string): boolean;
}

export function roundReadMemo<T>(): RoundReadMemo<T> {
  const values = new Map<string, { readonly value: T } | { readonly error: unknown }>();
  return {
    // A read that failed is not made again in the round either: the cell that needs it gets the same error.
    read(key, producer) {
      let kept = values.get(key);
      if (!kept) { try { kept = { value: producer() }; } catch (error) { kept = { error }; } values.set(key, kept); }
      if ('error' in kept) throw kept.error;
      return kept.value;
    },
    has: key => values.has(key),
  };
}

/** Make the reads before the first question, the next cell to sign first. One that fails stops nobody: its cell meets the error at its own turn.
 *  What does not fit into `limitMs` is read at the turn of its cell, as before. Returns how many were made. */
export async function readRoundRoad(reads: Iterable<() => unknown>, limitMs = Infinity, clock: () => number = Date.now): Promise<number> {
  const until = clock() + limitMs; let made = 0;
  for (const read of reads) {
    if (clock() >= until) break;
    try { read(); } catch { /* kept by the memo of the read */ }
    made++;
    await new Promise<void>(resolve => setImmediate(resolve));   // the round's heartbeat and answers get their turn between two reads
  }
  return made;
}
