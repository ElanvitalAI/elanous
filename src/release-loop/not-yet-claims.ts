/** RELEASE-NOTES-NOT-YET: things that landed but do not work for a person yet. The summary brain reads commit subjects only, so it
 *  announces them as benefits (0.4.23: «record demonstrations, and replay them as recipes» while a replay stops at the first button).
 *  The list lives in graphs/policies/release-proof.yaml notes.not_yet; delete a row once the feature passes on a real machine. */
export interface NotYet { readonly say: string; readonly match: RegExp }

export function parseNotYet(value: unknown): NotYet[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw new Error('release notes: invalid not_yet policy');
  return value.map((row: { say?: unknown; match?: unknown }) => {
    if (typeof row?.say !== 'string' || !row.say.trim() || typeof row.match !== 'string' || !row.match) throw new Error('release notes: invalid not_yet policy');
    return { say: row.say.trim(), match: new RegExp(row.match, 'i') };
  });
}

/** Tell the brain first … */
export const notYetInput = (input: string, rows: readonly NotYet[]): string => rows.length
  ? `${input.trimEnd()}\n\nThese do not work yet. Do not mention them, not even as a benefit:\n${rows.map(row => `- ${row.say}`).join('\n')}\n`
  : input;

/** … and drop what it says anyway, one sentence at a time, so the true part of a bullet stays. Nobody needs to be awake at the cut. */
export function dropNotYet(body: string, rows: readonly NotYet[]): { body: string; dropped: string[] } {
  const dropped: string[] = [];
  const lines = body.split(/\r?\n/).flatMap(line => {
    const bullet = /^\s*[-*]\s+/.exec(line)?.[0] ?? '';
    const kept = line.slice(bullet.length).split(/(?<=[.!?])\s+/).filter(sentence => {
      const hit = rows.some(row => row.match.test(sentence));
      if (hit) dropped.push(sentence);
      return !hit;
    });
    return kept.length ? [bullet + kept.join(' ')] : [];
  });
  return { body: lines.join('\n').trim(), dropped };
}
