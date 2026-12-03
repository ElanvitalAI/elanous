// WORK-NEXT-UNBOUND-MERGED-WAITS — a merged cell whose PR binding the butler has not read yet waits on the judge (lane a),
// never WIP 1 for its last writer nor READY for the pool. Expectations are literals (rule 11 · independent of the product).
import { describe, expect, test } from 'bun:test';
import { cellWaitOf, lanesOfTriage } from './cell-wait.js';

const awaitsBinding = (row: { mergedPrs?: number[]; notMine?: string[] }): boolean =>
  lanesOfTriage({ judge: [], evidence: [], supply: [{ id: 'X', ...row }] }).cells.X === 'judge';

const UNKNOWN = '#41280 PR body not read yet (binding unknown · next tick)';

describe('WORK-NEXT-UNBOUND-MERGED-WAITS', () => {
  test('a supply row whose only merged PR has an unknown binding waits on the judge', () => {
    const lanes = lanesOfTriage({ judge: [], evidence: [], supply: [{ id: 'BUS-EVENT-SOURCED-MEMORY', mergedPrs: [], notMine: [UNKNOWN] }] });
    expect(lanes.cells).toEqual({ 'BUS-EVENT-SOURCED-MEMORY': 'judge' });
    expect(cellWaitOf('BUS-EVENT-SOURCED-MEMORY', { prs: [], receipts: [], verdicts: [], lanes })).toBe('awaiting-judge');
  });

  test('a supply row with no merged PR, or a PR bound to another cell, stays supply (hand work)', () => {
    expect(awaitsBinding({ mergedPrs: [], notMine: [] })).toBe(false);
    expect(awaitsBinding({ mergedPrs: [] })).toBe(false);
    expect(awaitsBinding({ mergedPrs: [], notMine: ['#40001 binds OTHER-CELL (칸: OTHER-CELL)'] })).toBe(false);
    expect(awaitsBinding({ mergedPrs: [], notMine: [UNKNOWN, '#40001 binds OTHER-CELL (칸: OTHER-CELL)'] })).toBe(false);
    const lanes = lanesOfTriage({ judge: [], evidence: [], supply: [{ id: 'PLAIN', mergedPrs: [], notMine: [] }] });
    expect(lanes.cells).toEqual({});
    expect(cellWaitOf('PLAIN', { prs: [], receipts: [], verdicts: [], lanes })).toBe(null);
  });

  test('a draft PR of the cell keeps it the owner\'s own work', () => {
    const lanes = lanesOfTriage({ judge: [], evidence: [], supply: [{ id: 'C1', mergedPrs: [], notMine: [UNKNOWN] }] });
    const draft = { number: 9, head: 'a'.repeat(40), branch: 'hand/C1', title: 'feat: C1', draft: true };
    expect(cellWaitOf('C1', { prs: [draft], receipts: [], verdicts: [], lanes })).toBe(null);
  });

  test('evidence and judge lanes keep precedence over the unknown-binding rule', () => {
    const lanes = lanesOfTriage({ judge: [{ id: 'J' }], evidence: [{ id: 'E' }], supply: [{ id: 'E', mergedPrs: [], notMine: [UNKNOWN] }] });
    expect(lanes.cells).toEqual({ J: 'judge', E: 'evidence' });
  });
});
