import type { OldFindingAnswer, RowAnswer } from './cell-review-answer.js';

export interface CellReviewLanding { pr: number; landing: string }
export interface CellReviewRecord {
  securityKind?: import('../kit/requirement-judge/cell-review-scope.js').CellSecurityKind;
  cell: string;
  mainCommit: string;
  landings: readonly CellReviewLanding[];
  rowsHash: string;
  codeHash: string;
  reviewer: string;
  verdict: 'pass' | 'warn' | 'fail';
  reviewed: boolean;
  oldFindings: readonly { id: string; answer: OldFindingAnswer }[];
  newCoreFindings: readonly string[];
  rowAnswers?: readonly RowAnswer[];
  /** the reader saw the scene of the cell and what it said when it ran: the time of that proof */
  sceneShown?: string;
}
export interface CellReviewMeasured {
  cell: string;
  landings: readonly CellReviewLanding[];
  rowsHash: string;
  codeHash: string;
  oldFindingIds: readonly string[];
  rowIds: readonly string[];
}

/** The caller measures rows and code on main. Never infer freshness from the commit id alone. */
export function checkCellReview(record: CellReviewRecord, measured: CellReviewMeasured): { clear: boolean; reasons: string[] } {
  const reasons: string[] = [];
  if (record.cell !== measured.cell) reasons.push('cell differs');
  const landingKey = (v: CellReviewLanding) => `${v.pr}:${v.landing}`;
  const saved = record.landings.map(landingKey).sort();
  const expected = measured.landings.map(landingKey).sort();
  const uniquePrs = (values: readonly CellReviewLanding[]) => new Set(values.map(value => value.pr)).size === values.length;
  if (!expected.length || !uniquePrs(record.landings) || !uniquePrs(measured.landings) || new Set(expected).size !== expected.length || new Set(saved).size !== saved.length || JSON.stringify(saved) !== JSON.stringify(expected)) reasons.push('landed pull requests differ');
  if (!record.rowsHash || record.rowsHash !== measured.rowsHash) reasons.push('completion rows changed');
  if (!record.codeHash || record.codeHash !== measured.codeHash) reasons.push('reviewed code changed');
  if (!record.mainCommit || !record.reviewer || record.reviewed !== true) reasons.push('review not completed');
  // Finding numbers refer to the precise measured order, not merely its set.
  // Reordering could otherwise attribute a "gone" location to another finding.
  const ids = record.oldFindings.map(f => f.id);
  const expectedIds = [...measured.oldFindingIds];
  if (new Set(ids).size !== ids.length || new Set(expectedIds).size !== expectedIds.length || JSON.stringify(ids) !== JSON.stringify(expectedIds)) reasons.push('old findings differ');
  if (record.oldFindings.some((f, i) => f.answer.number !== i + 1 || f.answer.status !== 'gone' || !f.answer.file || !Number.isSafeInteger(f.answer.line) || f.answer.line < 1)) reasons.push('old finding not answered gone with location');
  const rows = record.rowAnswers;
  if (!Array.isArray(rows) || rows.length !== measured.rowIds.length || new Set(rows.map(r => r?.id)).size !== rows.length ||
      measured.rowIds.some(id => !rows.some(r => r?.id === id)) || rows.some(r => !r || !['kept', 'broken'].includes(r.status) || !r.file || !Number.isSafeInteger(r.line) || r.line < 1 || (r.status === 'broken' && !r.reason?.trim()))) reasons.push('completion row answers missing or invalid; review must be asked again');
  for (const row of rows ?? []) if (row?.status === 'broken') reasons.push(`broken row ${row.id}: ${row.reason}`);
  if (record.newCoreFindings.length) reasons.push('new core finding');
  if (record.verdict !== 'pass' && record.verdict !== 'warn') reasons.push('review verdict not clear');
  return { clear: reasons.length === 0, reasons };
}
