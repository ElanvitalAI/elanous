// CLASH-SECOND-READ. S: the guards count lines and words. C: an answer can hold every line of both sides and still kill one change: 12-25 main's
// old `return` was left standing in front of the branch's stricter condition, so the condition never ran, and the tests stayed green. Q: who sees
// that? A: a second brain reads the three changes and says KEPT or LOST; LOST goes back to the solver as the reason. No clear word = not kept.
export interface ReadAsk { readonly path: string; /** the name of the brain that solved it */ readonly solver: string; /** base → branch */ readonly own: string; /** base → main */ readonly main: string; /** main → answer */ readonly solved: string; /** The caller knows whether this file needs the strict rule. */ readonly guarded?: boolean; readonly onNote?: (note: string) => void }

const SYSTEM = [
  'Two branches changed one file, and a tool merged them. Is there an input or state for which the merged file no longer does what the branch or main made it do?',
  'Read the pull request\'s change, main\'s change, and what the merged file changes against main. Consider the behaviour of both sides.',
  'Repeated or redundant code, code never reached because the same check already ran, and a fallback that gives the same result are not by themselves losses. A repeated side effect can be a loss if it changes behaviour.',
  'A commented-out copy is not running code. If either side had it running and that behaviour is gone, name the input and what happens instead.',
  'Do not judge whether the changes are good, and do not mind wording, order or comments. If main already had the same change, it is kept.',
  'Reply with one line: KEPT, or LOST: <branch or main; input or state; what happens now instead>.',
].join('\n');
// The extraction is deliberately separate from the verdict: the reader must not infer
// missing details from the diffs or assume an unstated condition. Uncertainty fails closed.
const EXTRACT = [
  'Extract only what the quoted LOST explanation explicitly states, not what might be inferred from the code.',
  'Return JSON only: {"side": "branch" or "main" or null, "input": string or null, "instead": string or null, "certainty": "clear" or "uncertain"}.',
  'side identifies whose behaviour is gone; input describes the input or state; instead describes what happens now.',
  'Use null for a clearly absent part. Use certainty "uncertain" if you cannot tell whether any part is present. Do not invent a part.',
  'A claim that code is repeated, redundant, never needed, or a fallback gives the same result is not itself a behavioural loss.',
].join('\n');

interface Parts { side: 'branch' | 'main' | null; input: string | null; instead: string | null; certainty: 'clear' | 'uncertain' }
function readParts(text: string): Parts | null {
  try {
    const p: unknown = JSON.parse(text.trim());
    if (!p || typeof p !== 'object' || Array.isArray(p)) return null;
    const v = p as Record<string, unknown>;
    const part = (x: unknown): boolean => x === null || (typeof x === 'string' && x.trim().length > 0);
    if ((v.side !== null && v.side !== 'branch' && v.side !== 'main') || !part(v.input) || !part(v.instead) || (v.certainty !== 'clear' && v.certainty !== 'uncertain')) return null;
    return v as unknown as Parts;
  } catch { return null; }
}

const READ_MAX = 120_000; // not-policy: characters of the three changes a reader is given

const NEAR = 60; // not-policy: base lines between a change of main and the branch's change it can touch
/** Main's change of a long file, only where it comes near the branch's: both are diffs from the same base. */
export function nearParts(main: string, own: string): string {
  const cut = (d: string): Array<{ from: number; to: number; text: string }> => d.split(/^(?=@@ )/mu).filter(t => t.startsWith('@@ ')).map(text => { const m = /^@@ -(\d+)(?:,(\d+))?/u.exec(text)!; return { from: Number(m[1]), to: Number(m[1]) + Number(m[2] ?? 1), text }; });
  const mine = cut(own);
  return cut(main).filter(h => mine.some(o => h.from <= o.to + NEAR && h.to >= o.from - NEAR)).map(h => h.text).join('');
}

export async function secondRead(o: ReadAsk, readers: ReadonlyArray<(system: string, user: string) => Promise<string>>): Promise<string | null> {
  const main = nearParts(o.main, o.own);
  if (o.own.length + main.length + o.solved.length > READ_MAX) return 'needs a reader, the change is too long to be read again';
  const user = [`File: ${o.path}`, '--- the pull request\'s change (base to branch)', o.own, '--- main\'s change (base to main), the parts near it', main, '--- the merged file against main', o.solved || '(no difference: the merged file is main\'s)'].join('\n');
  let why = 'nobody answered';
  for (const read of readers) {
    let text: string;
    try { text = await read(SYSTEM, user); } catch (e) { why = String((e as Error).message ?? e).slice(0, 80); continue; }
    const word = /^\W*(KEPT|LOST)\b[:\s]*(.*)$/mu.exec(text);
    if (!word) { why = 'no clear word'; continue; }
    if (word[1] === 'KEPT') return null;
    const reason = word[2]!.trim() || 'one change no longer takes effect';
    // Only downgrade remarks whose lack of a named side and input is clear. Ambiguous prose
    // may describe a real loss: keep the old refusal rather than guessing it is incomplete.
    const repeatOnly = /^(?:(?:the )?(?:inner |outer |later |earlier |same )?(?:check|test|condition|guard|fallback|code|line) (?:is |was )?(?:redundant|repeated|duplicated|unnecessary)|adds no effective check; the later unconditional check rejects the same)[.!]?$/iu.test(reason);
    const emptyRemark = /^no longer works[.!]?$/iu.test(reason);
    if (o.guarded) return reason;
    if (repeatOnly || emptyRemark) { o.onNote?.(reason); return null; }
    // Ask the same independent reader to extract, not to judge the merge again.
    // A missing or malformed extraction and uncertainty must preserve the refusal.
    let parts: Parts | null = null;
    try { parts = readParts(await read(EXTRACT, JSON.stringify({ explanation: reason }))); } catch { /* retain refusal */ }
    if (parts?.certainty === 'clear' && (!parts.side || !parts.input || !parts.instead)) {
      o.onNote?.(reason);
      return null;
    }
    return reason;
  }
  return `needs a reader, the answer could not be read again (${why})`;
}
