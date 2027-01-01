// Per-talk record of an answer the person explicitly confirmed on the card.
export interface WorkFact { readonly task: string; readonly answer: string | null }
const MOST_JOBS = 10; // not-policy: keep this card compact
const MOST_CHARS = 4000; // not-policy: one compact note; never cut a value in half

export function recordWork(facts: readonly WorkFact[], task: string, answer: string | null): readonly WorkFact[] {
  if (!task.trim() || !answer?.trim() || task.length + answer.length > MOST_CHARS) return facts;
  const next = [...facts.filter((fact) => fact.task !== task), { task, answer }];
  while (next.length > MOST_JOBS || next.reduce((size, fact) => size + fact.task.length + (fact.answer?.length ?? 0), 0) > MOST_CHARS) next.shift();
  return next;
}
