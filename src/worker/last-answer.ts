// RELAY-LAST-ANSWER-IN-REASON (12-22: «no-commit-after-2-nudges» was the fleet's top failure, and the brain's own explanation was dropped).
// A failure reason is two parts: the machine's words, then the brain's last answer behind one marker. Only the first part is
// classified — free text such as «in progress» or «HQ heavy» would otherwise pick a failure class.
import { redactSecretText } from '../debug/secret-redaction.js';

const MARK = '\n[last-answer] ';

/** The part of a failure reason the failure classes may read. */
export function failureHead(reason: string): string {
  const at = reason.indexOf(MARK), head = at < 0 ? reason : reason.slice(0, at);
  // A reply that ends in its own CHILD_RESULT line is all the brain's words (12-22: «isolation-hardcode-gate: PASS» made nine finished
  // goals isolation refusals). Its verdict line counts, and a line where it asks for a split or says it is blocked; a machine reason carries that line inside one row.
  const lines = head.split('\n').map(l => l.trim());
  const verdict = lines.filter(l => /^CHILD_RESULT \S+ pr=/.test(l)).at(-1);
  return verdict === undefined ? head : [...lines.filter(l => l !== verdict && /\bneeds-decompose\b|^\W*blocked\b/i.test(l)), verdict].join('\n');
}

const KEPT_END = 600; // not-policy: characters of each end the ledger row keeps

/**
 * A summary short enough for a ledger row, with both ends. The front names the cause and the end shows the last step: with only the end kept, 27 goals
 * that had «gave up with work left» in front waited six hours each for a cause (12-27). A cut that swallows the mark of the last answer
 * puts it back, so the brain's words are never read as the cause.
 */
export function keepBothEnds(summary: string): string {
  if (summary.length <= KEPT_END * 2) return summary;
  const at = summary.indexOf(MARK), hidden = at > KEPT_END - MARK.length && at < summary.length - KEPT_END;
  return `${summary.slice(0, hidden ? Math.min(at, KEPT_END) : KEPT_END)}${hidden ? MARK : '\n…\n'}${summary.slice(-KEPT_END)}`;
}

export interface LastAnswerPolicy { readonly maxChars: number; readonly prerequisite: readonly RegExp[]; readonly split: readonly RegExp[] }

export function parseLastAnswerPolicy(raw: unknown): LastAnswerPolicy {
  const p = raw as { max_chars?: unknown; prerequisite?: unknown; split?: unknown } | null | undefined;
  const patterns = (key: 'prerequisite' | 'split'): RegExp[] => {
    const list = p?.[key];
    if (!Array.isArray(list) || !list.length || !list.every(x => typeof x === 'string' && x)) throw new Error(`last_answer: invalid ${key}`);
    return list.map(x => new RegExp(x as string, 'i'));
  };
  const max = p?.max_chars;
  if (typeof max !== 'number' || !Number.isSafeInteger(max) || max <= 0 || max > 500) throw new Error('last_answer: max_chars must be 1–500');
  return { maxChars: max, prerequisite: patterns('prerequisite'), split: patterns('split') };
}

/** `failure` ⊕ the brain's verdict (when it said the goal must be split, or waits for work that is not on main) ⊕ its redacted answer.
 *  `secrets` = exact values this process holds; they are removed before the text is cut, so a cut never leaves half a secret readable. */
export function withLastAnswer(failure: string, answer: string, p: LastAnswerPolicy, secrets: readonly (string | null | undefined)[] = []): string {
  let text = answer;
  for (const s of secrets) if (s) text = text.split(s).join('***');
  text = redactSecretText(text).replace(/\s+/g, ' ').trim();
  if (!text) return failure;
  const verdict = p.prerequisite.some(r => r.test(text)) ? 'prerequisite' : p.split.some(r => r.test(text)) ? 'split' : null;
  // «Decide this first» in the formal end line is the body's answer, not a body that did nothing (12-23: asked three times, given up unread).
  const asks = /CHILD_RESULT (\S+) pr=none\b[^\n]{0,40}\bneeds-decision\b/.exec(text)?.[1];
  const chars = [...text];
  const cut = chars.length > p.maxChars ? `${chars.slice(0, p.maxChars - 1).join('')}…` : text;
  return `${failure}${verdict ? ` · needs-decompose: ${verdict}` : asks ? ` · CHILD_RESULT ${asks} pr=none needs-decision` : ''}${MARK}${cut}`;
}
