// REVIEW-ASKS-AGAIN-WITH-WHOLE-FILES (DIRECTOR 12-23 10:46 KST): a second-round reviewer that could not see enough code wrote «cannot be
// confirmed · OP-DECISION» and kept the finding open. On 12-23 that alone failed 81 of 221 second rounds, and each waited for a person who read
// the file and wrote a row. The same reviewer is now asked once more, in the same review, with the files its answer names shown whole.
// It is the reviewer that closes a finding, with its reason, never this code. A finding it can still not confirm stays open.
import { planReviewChunks, type ReviewerContextItem, type ReviewInput } from './pr-review-prompt.js';
import { citedReviewPaths } from './review-finding-key.js';
import type { ReviewResult } from './pr-review-result.js';

const PROMPT_RESERVE_BYTES = 40_000; // not-policy: the instructions, scope lines and notes around the code
const ROW = /^DELTA-FINDING\s+(\d+):\s*(FIXED|OPEN)\s*[|—]\s*(\S.*)$/i;
const rowOf = (line: string): { n: number; open: boolean; why: string } | undefined => {
  const m = ROW.exec(line.trim());
  return m ? { n: Number(m[1]), open: m[2]!.toUpperCase() === 'OPEN', why: m[3]! } : undefined;
};
const numberOf = (line: string): number | undefined => { const m = /^DELTA-FINDING\s+(\d+):/i.exec(line.trim()); return m ? Number(m[1]) : undefined; };

/** A closing answer names the file and line it read, or the file and a name in it, says what changed there, and does not say in the same breath that it could not tell. */
const NAMES_A_PLACE = /[\w-]\.(?:tsx?|m?js|cjs|py|sh|ps1|kt|swift|cs|ya?ml|json|md)`?(?::\d+|(?:'s|의)?\s*§?\s*`[\w.$]+)/i;
const UNSURE = /OP-DECISION|undecided|unsure|unclear|unknown|unverified|not (?:sure|confirmed|verified|shown|visible)|(?:cannot|can't|could not|unable to) (?:be )?(?:confirm|verif|tell|decide|determine|see)|확인(?:할 수|하지 못|이? ?안 ?[됐됨돼]|불가| 필요)|미확인|미결정|판단(?:할 수 없|하지 못|불가)|알 수 없/i;
const PLACES = new RegExp(`[\\w./-]*${NAMES_A_PLACE.source}`, 'gi'), REASON_CHARS = 6; // not-policy: a few words beside the place
const closes = (why: string): boolean => NAMES_A_PLACE.test(why) && !UNSURE.test(why)
  && why.replace(PLACES, '').replace(/[^\p{L}\p{N}]/gu, '').length >= REASON_CHARS;

/** The earlier findings this answer left open only because it could not decide them (its own `OP-DECISION` mark). */
export function undecidedFindings(review: Pick<ReviewResult, 'requirements'>): { n: number; why: string }[] {
  return (review.requirements ?? []).flatMap(line => { const r = rowOf(line); return r?.open && r.why.includes('OP-DECISION') ? [{ n: r.n, why: r.why }] : []; });
}

/** Files to show whole: those the finding and the answer name, then the PR's own code files. A bare `runner.ts` is the PR's file of that name. */
export function filesToShow(findings: readonly string[], undecided: readonly { n: number; why: string }[], own: readonly string[]): string[] {
  const code = own.filter(path => /\.(?:ts|tsx|js|mjs|cjs|py|sh|ps1|kt|swift|cs|ya?ml)$/.test(path));
  const named = undecided.flatMap(u => [...citedReviewPaths(u.why), ...citedReviewPaths(findings[u.n - 1] ?? '')])
    .flatMap(path => { const inPr = path.includes('/') ? [] : own.filter(o => o.endsWith('/' + path)); return inPr.length ? inPr : [path]; });
  return [...new Set([...named, ...code])];
}

/** The second question, or undefined when no file could be shown that the first question had not shown whole already.
 *  It is one turn: a change that the reviewer reads in several parts keeps its first answer. */
export function secondQuestion(input: ReviewInput, undecided: readonly { n: number; why: string }[], files: readonly ReviewerContextItem[],
  shownWhole: ReadonlySet<string>, maxBytes: number): ReviewInput | undefined {
  const plan = planReviewChunks(input.prDiff);
  if (plan.passes.length > 1 || !plan.coversAll || plan.coveredChars !== input.prDiff.length) return undefined; // the reviewer would read the rest in more turns
  const names = new Set(files.map(file => file.label));
  const kept = (input.reviewerContext ?? []).filter(item => !names.has(item.label) && (item.image || shownWhole.has(item.label)));
  const bytes = (text: string): number => Buffer.byteLength(text);
  const taken = bytes(input.prDiff) + bytes(input.phaseIntent) + kept.reduce((sum, item) => sum + (item.image ? 0 : bytes(item.body)), 0);
  let room = Math.min(maxBytes, (input.inputCapBytes ?? Infinity) - taken - PROMPT_RESERVE_BYTES);
  const whole: ReviewerContextItem[] = [];
  for (const file of files) if (bytes(file.body) <= room) { whole.push(file); room -= bytes(file.body); } // a cut file would only repeat the first answer
  if (!whole.some(file => !shownWhole.has(file.label))) return undefined;
  const labels = new Set(whole.map(file => file.label));
  return {
    ...input,
    reviewerContext: [...kept, ...whole],
    wholeFiles: [...labels],
    phaseIntent: `${input.phaseIntent}\n\n## Second question in this review\n`
      + `You left finding ${undecided.map(u => u.n).join(', ')} undecided for want of code. These files are now below in full: ${[...labels].join(', ')}.\n`
      + 'Judge every earlier finding again in the same format. FIXED or OPEN needs the file and line you read. Keep OP-DECISION only if these files still do not answer it.',
  };
}

/** The first answer with its undecided rows replaced by what the second one says of them, plus any new finding the second one made. */
export function withSecondAnswer(first: ReviewResult, second: ReviewResult, undecided: readonly { n: number }[]): { review: ReviewResult; closed: number[] } {
  if (second.reviewed !== true) return { review: first, closed: [] };
  const asked = new Set(undecided.map(u => u.n));
  // One finding, one answer with its reason: a finding answered twice, or closed without the file that shows it, was not decided.
  const lines = second.requirements ?? [];
  const answers = lines.flatMap(line => { const row = rowOf(line);
    return row && asked.has(row.n) && (row.open || closes(row.why)) && lines.filter(other => numberOf(other) === row.n).length === 1 ? [{ line, row }] : []; });
  const answered = new Set(answers.map(a => a.row.n));
  const fresh = second.mustFix.filter(text => !first.mustFix.includes(text)); // marked or not; the delta assessment judges them as it does those of a first answer
  return {
    review: { ...first,
      requirements: [...(first.requirements ?? []).filter(line => { const n = numberOf(line); return n === undefined || !answered.has(n); }), ...answers.map(a => a.line)],
      mustFix: [...first.mustFix, ...fresh],
      ...(second.securityFindings?.length ? { securityFindings: [...(first.securityFindings ?? []), ...second.securityFindings.filter(f => fresh.includes(f.text))] } : {}) },
    closed: answers.filter(a => !a.row.open).map(a => a.row.n),
  };
}
