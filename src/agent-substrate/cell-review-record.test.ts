import { afterEach, expect, test } from 'bun:test';
import { checkCellReview, type CellReviewRecord, type CellReviewMeasured } from './cell-review-record.js';

const savedEnv = { ...process.env };
afterEach(() => {
  for (const key of Object.keys(process.env)) if (!(key in savedEnv)) delete process.env[key];
  Object.assign(process.env, savedEnv);
});

const record: CellReviewRecord = { cell: 'CELL', mainCommit: 'main1', landings: [{ pr: 1, landing: 'a' }, { pr: 2, landing: 'b' }, { pr: 3, landing: 'c' }], rowsHash: 'rows', codeHash: 'code', reviewer: 'other', reviewed: true, verdict: 'pass', oldFindings: [{ id: 'old', answer: { number: 1, status: 'gone', file: 'src/a.ts', line: 3 } }], newCoreFindings: [], rowAnswers: [{id:'C1',status:'kept',file:'src/a.ts',line:3}] };
const measured: CellReviewMeasured = { cell: record.cell, landings: record.landings, rowsHash: 'rows', codeHash: 'code', oldFindingIds: ['old'], rowIds: ['C1'] };

test('clear only with the complete measured cell and old finding resolved', () => {
  expect(checkCellReview(record, measured)).toEqual({ clear: true, reasons: [] });
  // The caller supplies the same measured code hash when a later main commit changes unrelated code.
  expect(checkCellReview(record, { ...measured, codeHash: 'code' })).toEqual({ clear: true, reasons: [] });
});

test('duplicate pull request identities and reordered findings cannot clear', () => {
  const duplicate = [{ pr: 1, landing: 'a' }, { pr: 1, landing: 'other' }];
  expect(checkCellReview({ ...record, landings: duplicate }, { ...measured, landings: duplicate }).reasons).toContain('landed pull requests differ');
  const second = { id: 'other', answer: { number: 2, status: 'gone' as const, file: 'src/b.ts', line: 4 } };
  expect(checkCellReview({ ...record, oldFindings: [...record.oldFindings, second] }, { ...measured, oldFindingIds: ['other', 'old'] }).reasons).toContain('old findings differ');
});

test('each changed input and each failure blocks the review', () => {
  const cases: Array<[CellReviewRecord, CellReviewMeasured, string]> = [
    [record, { ...measured, landings: measured.landings.slice(0, 2) }, 'landed pull requests differ'],
    [record, { ...measured, rowsHash: 'changed' }, 'completion rows changed'],
    [record, { ...measured, codeHash: 'changed' }, 'reviewed code changed'],
    [record, { ...measured, oldFindingIds: ['old', 'missing'] }, 'old findings differ'],
    [{ ...record, oldFindings: [{ id: 'old', answer: { number: 1, status: 'still there' } }] }, measured, 'old finding not answered gone with location'],
    [{ ...record, newCoreFindings: ['broken'] }, measured, 'new core finding'],
    [{ ...record, verdict: 'fail' }, measured, 'review verdict not clear'],
    [{ ...record, reviewed: false }, measured, 'review not completed'],
  ];
  for (const [saved, current, reason] of cases) {
    const result = checkCellReview(saved, current);
    expect(result.clear).toBe(false);
    expect(result.reasons).toContain(reason);
  }
});
