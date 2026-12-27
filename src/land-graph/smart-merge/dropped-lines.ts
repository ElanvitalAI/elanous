/** Non-blank lines main (theirs) has that the resolution lacks and the PR's own change (base → ours) did not remove (line multisets). */
export function droppedMainLines(base: string, ours: string, theirs: string, out: string): string[] {
  const bag = (t: string) => { const m = new Map<string, number>(); for (const l of t.split('\n')) { const k = l.trim(); if (k) m.set(k, (m.get(k) ?? 0) + 1); } return m; };
  const outBag = bag(out); const oursBag = bag(ours); const baseBag = bag(base);
  const dropped: string[] = [];
  for (const [line, n] of bag(theirs)) {
    const missing = n - (outBag.get(line) ?? 0);
    if (missing <= 0) continue;
    // the PR's own removals of this line (in base, gone from ours) are allowed
    const ownRemoved = Math.max(0, (baseBag.get(line) ?? 0) - (oursBag.get(line) ?? 0));
    for (let i = 0; i < missing - ownRemoved; i++) dropped.push(line);
  }
  return dropped;
}
