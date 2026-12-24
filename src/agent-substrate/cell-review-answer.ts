import { reviewedResultFromRaw, type ReviewResult } from './pr-review-result.js';

/** A location is required when a reviewer says an earlier finding is gone. */
export type OldFindingAnswer =
  | { number: number; status: 'gone'; file: string; line: number }
  | { number: number; status: 'still there' };

export type RowAnswer = { id: string; file: string; line: number } &
  ({ status: 'kept' } | { status: 'broken'; reason: string });

export type CellReviewAnswer =
  | { valid: true; review: ReviewResult; answers: OldFindingAnswer[]; rowAnswers: RowAnswer[] }
  | { valid: false; reason: string };

/**
 * Cell reviews use the ordinary review parser, plus one explicit line per old
 * finding: `OLD 1: gone path/to/file.ts:42` or `OLD 1: still there`.
 * Missing, repeated, extra or malformed answers must never become a clear review.
 */
export function parseCellReviewAnswer(text: string, oldFindingCount: number, rowIds: readonly string[] = [], files: readonly { path: string; text: string; lineCount?: number }[] = []): CellReviewAnswer {
  if (!Number.isSafeInteger(oldFindingCount) || oldFindingCount < 0) return { valid: false, reason: 'invalid old finding count' };
  const answers = new Map<number, OldFindingAnswer>();
  for (const line of text.split(/\r?\n/u)) {
    if (!/^\s*(?:[-*]\s*)?OLD\b/iu.test(line)) continue;
    const match = /^\s*(?:[-*]\s*)?OLD\s+(\d+):\s*(?:(still there)|(gone)\s+(.+):(\d+))\s*$/iu.exec(line);
    if (!match) return { valid: false, reason: 'malformed old finding answer' };
    const number = Number(match[1]);
    if (!Number.isSafeInteger(number) || number < 1 || number > oldFindingCount || answers.has(number)) {
      return { valid: false, reason: `unexpected or duplicate old finding ${match[1]}` };
    }
    if (match[2]) answers.set(number, { number, status: 'still there' });
    else {
      const file = match[4]!.trim();
      const location = Number(match[5]);
      if (!file || !Number.isSafeInteger(location) || location < 1) return { valid: false, reason: `invalid location for old finding ${number}` };
      answers.set(number, { number, status: 'gone', file, line: location });
    }
  }
  for (let number = 1; number <= oldFindingCount; number++) {
    if (!answers.has(number)) return { valid: false, reason: `missing old finding ${number}` };
  }
  const rowAnswers = new Map<string, RowAnswer>();
  for (const line of text.split(/\r?\n/u)) {
    if (!/^\s*(?:[-*]\s*)?ROW\b/iu.test(line)) continue;
    const match = /^ROW (.+?): (kept|broken) (.+?):(\d+)(?: (\S.*))?$/u.exec(line);
    if (!match) return { valid: false, reason: 'malformed row answer' };
    const [, id, status, file, rawLine, reason] = match;
    const location = Number(rawLine);
    const source = files.find(f => f.path === file);
    if (!rowIds.includes(id!) || rowAnswers.has(id!)) return { valid: false, reason: `unexpected or duplicate row ${id}` };
    if ((status === 'broken' ? !reason?.trim() || /[.!?]\s+\S/u.test(reason ?? '') : reason !== undefined) || !Number.isSafeInteger(location) || location < 1 ||
        !source || source.lineCount === undefined || location > source.lineCount) return { valid: false, reason: `invalid row answer ${id}` };
    rowAnswers.set(id!, status === 'broken'
      ? { id: id!, status: 'broken', file: file!, line: location, reason: reason! }
      : { id: id!, status: 'kept', file: file!, line: location });
  }
  for (const id of rowIds) if (!rowAnswers.has(id)) return { valid: false, reason: `missing row ${id}` };
  const reviewText = text.split(/\r?\n/u).filter(line => !/^\s*(?:[-*]\s*)?(?:OLD|ROW)\b/iu.test(line)).join('\n');
  const review = reviewedResultFromRaw(reviewText, undefined);
  if (!review.reviewed) return { valid: false, reason: review.failureReason ?? 'review verdict not parsed' };
  return { valid: true, review, answers: [...answers.values()].sort((a, b) => a.number - b.number), rowAnswers: [...rowAnswers.values()] };
}
