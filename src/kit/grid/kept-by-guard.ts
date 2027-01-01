// Situation: a light body (subagent) may change files that only a child harness may change. The guard of the worker (capsule-security-result.ts) then keeps
// its result back and asks for a child harness. Complication: the captain asked the same light body again, and that one found the refused repair in the saved
// work and said «already so» (12-31). Question: how does a captain answer the guard? Answer: with a child harness, once, from the start of the piece; a second
// refusal is the last word. Observe = the rows of receipts.jsonl name the line of the guard · judge = only the guard's own words at the head of an end count ·
// recover = the piece rests with the reason, for a person.
import { redactSecretText } from '../../debug/secret-redaction.js';
import { REFUSED } from '../../worker/capsule-security-result.js';

export const HEAVY = 'child-harness';
/** The first words of the reason of a piece that no further body gets. */
export const BOTH_REFUSED = 'the light body and the child harness were both refused';

/** The line of the guard at the head of this end, or null. The same words further on are quoted by a body and mean nothing. */
export function keptByGuard(end: { readonly state: string; readonly summary: string }): string | null {
  const at = end.summary.indexOf(REFUSED);
  if (end.state === 'done' || at < 0 || !/^(?:incomplete \S+ · |(?:Error: )*)$/u.test(end.summary.slice(0, at))) return null;
  return redactSecretText(end.summary.slice(at).split(/ · |\n/u)[0]!).slice(0, 400);   // not-policy: length of a sentence
}
