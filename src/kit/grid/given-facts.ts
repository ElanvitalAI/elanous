/** Verify literal quotations against the question, never against instructions or other context. */
export function givenEvidence(question: string, evidence: string | undefined, allowNoQuotes = false): string | null {
  if (evidence?.trim() === 'NO FACTS USED') return null;
  const text = evidence ?? '';
  const pattern = /"([^"\n]+)"|`([^`\n]+)`/gu;
  const quotes = [...text.matchAll(pattern)].map(m => m[1] ?? m[2] ?? '').filter(q => q.trim());
  const wrong = quotes.find(q => !question.includes(q));
  if (wrong) return `quote does not match the question: ${JSON.stringify(wrong)}`;
  if (!quotes.length && !allowNoQuotes) return 'no quoted question evidence';
  if (/\d/u.test(text.replace(pattern, ''))) return 'quote does not match the question: unquoted number in answer';
  if (!quotes.length) return text.trim() ? null : 'no quoted question evidence';
  return null;
}

/** A plain statement of missing information can stand alone without asserting a fact. */
export function missingGivenFact(answer: string): boolean {
  return /^the question does not (?:say|state|specify|mention|give|include) [^.!?\n]+[.!?]?$/iu.test(answer.trim());
}
