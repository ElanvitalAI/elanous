/** Hit list of a stale-base-revert why: «file←sha (own), file←sha (not own)» (the land deps' staleRevert format). */
const hitsOf = (why: string | undefined): string[] =>
  (why ?? '').replace(/^gate refused this head:\s*/, '').split(/,\s+/);

// Preserve the command's paths when a fresh guard cannot determine ownership. Keep that uncertainty in the ledger.
export function unmeasuredRevert(text: string, files: string[]): string {
  const hits = Array.from(text.matchAll(/^  - (.+?): \d+ lines from (\S+)/gm), m => `${m[1]}←${m[2]}`);
  const candidates = hits.length ? hits : (files.length ? files : ['<path>']).map(file => `${file}←unknown`);
  return candidates.map(hit => `${hit} (ownership unmeasured)`).join(', ');
}

/** Every wiped file is in the PR's own change — a refresh (merge main) cannot heal it; the own diff must change. A
 *  command refusal with an explicitly unmeasured recheck gets the same hold. A truncated / untagged hit is not proof → false (the old refresh route stays). */
export function ownOnlyRevert(why: string | undefined): boolean {
  const hits = hitsOf(why);
  return hits.length > 0 && hits.every(h => /^.+←.+ \((?:own|ownership unmeasured)\)\s*$/.test(h));
}

/** The incident and any replacement writer get the same head-bound candidate, never an automatic declaration. */
export function ownRevertAdvice(head: string, extra: string): string | null {
  const [summary, ...detail] = extra.split('\n');
  if (!summary || !ownOnlyRevert(summary)) return null;
  const files = new Set(hitsOf(summary).map(hit => hit.split('←')[0]!));
  return [
    `Check the removed lines at ${head.slice(0, 12)}. If intentional, explain each confirmed change in the PR body without pushing a merge.`,
    'Otherwise restore the missing lines and push. Candidates for this head only:',
    ...Array.from(files, file => `Intended removal: ${file} (<reason>)`),
    summary, ...detail.filter(line => line.startsWith('  - ')),
  ].join('\n');
}

/** Replay in ledger order. A new verdict supersedes the previous one on that PR and head. */
export function ownRevertHeads(rows: readonly import('./repair-lane.js').LandRow[], nowMs: number): Set<string> {
  const ownReverts = new Set<string>();
  for (const r of rows) {
    if (r.synthetic || Date.parse(r.at) > nowMs) continue;
    const key = `${r.pr}@${r.head}`;
    if (r.event === 'refused' || (r.event === 'decision' && r.action === 'refuse' && r.cls === 'stale-base-revert')) {
      if (r.cls === 'stale-base-revert' && ownOnlyRevert(r.why)) ownReverts.add(key);
      else ownReverts.delete(key);
    } else if (r.event === 'landed' || (r.event === 'decision' && r.action === 'land')) ownReverts.delete(key);
  }
  return ownReverts;
}
