import { TriageUnanswered, type TriageAnswers } from './triage-answers.js';

/** READY-PRS-GET-THEIR-TURN: first what is known without asking · then the PRs that have no answer as they are now, a draft and a ready one in
 *  turn (a finished draft waits for this run alone, a ready one for its check), the longest waiting first · with time left, the old answers.
 *  Without kept answers every PR is read in the given order. A read that fails goes to `failed` and has no row. */
export function readInTurn<P extends { readonly number: number; readonly draft?: boolean }, T>(prs: readonly P[], answers: TriageAnswers | undefined, readOne: (p: P) => T,
  failed: (p: P, e: unknown) => void, progress?: (seen: number, of: number) => void): Map<number, T> {
  const read = new Map<number, T>();
  let seen = 0;
  progress?.(seen, prs.length);
  const ask = (p: P) => {
    try { read.set(p.number, readOne(p)); } catch (e) { if (!(e instanceof TriageUnanswered)) { read.delete(p.number); failed(p, e); } }
  };
  if (!answers) {
    for (const p of prs) { ask(p); progress?.(++seen, prs.length); }
    return read;
  }
  const missing: P[] = [], old: P[] = [];
  for (const p of prs) {
    try { const r = answers.standing(() => readOne(p)); read.set(p.number, r.value); if (r.old) old.push(p); }
    catch (e) { if (e instanceof TriageUnanswered) { (e.unread ? old : missing).push(p); continue; } failed(p, e); }
    progress?.(++seen, prs.length);
  }
  const turn = (a: P, b: P) => answers.askedAt(a.number) - answers.askedAt(b.number);
  const drafts = missing.filter(p => p.draft).sort(turn), ready = missing.filter(p => !p.draft).sort(turn);
  const next = Array.from({ length: Math.max(drafts.length, ready.length) }, (_, i) => [drafts[i], ready[i]]).flat().filter(p => p !== undefined);
  for (const p of [...next, ...old.sort(turn)]) {
    const known = read.has(p.number);
    if (known && answers.spent) continue;
    ask(p);
    if (!known) progress?.(++seen, prs.length);
  }
  return read;
}
