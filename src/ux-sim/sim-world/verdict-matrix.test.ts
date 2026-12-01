import { describe, expect, test } from 'bun:test';
import {
  auditVerdictMatrix,
  formatVerdictMatrixMarkdown,
  TARGET_1124_VERDICT_MATRIX,
  type VerdictMatrixRow,
} from './verdict-matrix.js';

describe('sim-world TARGET-1124 verdict matrix', () => {
  test('has zero empty cells and covers all three TARGET-1124 sections (§1~§3)', () => {
    const audit = auditVerdictMatrix(TARGET_1124_VERDICT_MATRIX);
    expect(audit.ok).toBe(true);
    expect(audit.unmappedRowIds).toEqual([]);
    expect(audit.duplicateRowIds).toEqual([]);
    expect(audit.missingScenarioIds).toEqual([]);
    expect(audit.mappedRows).toBe(audit.totalRows);
    expect(audit.sectionCounts['§1-ta-cutover']).toBe(4);
    expect(audit.sectionCounts['§2-graph-runner']).toBe(4);
    expect(audit.sectionCounts['§3-supervisors-and-memory']).toBe(4);
  });

  test('fails closed when a verdict row is unmapped, missing scenarios, duplicated, or references unregistered scenario', () => {
    const withEmptyCell: VerdictMatrixRow[] = [
      ...TARGET_1124_VERDICT_MATRIX,
      {
        rowId: 'T1124-9.9',
        section: '§2-graph-runner',
        verdictLine: 'unmapped line',
        suite: 'graph',
        scenarioIds: [],
        evidenceContract: '',
        status: 'unmapped',
      },
    ];
    const emptyAudit = auditVerdictMatrix(withEmptyCell);
    expect(emptyAudit.ok).toBe(false);
    expect(emptyAudit.unmappedRowIds).toEqual(['T1124-9.9']);

    const withDup: VerdictMatrixRow[] = [
      ...TARGET_1124_VERDICT_MATRIX,
      TARGET_1124_VERDICT_MATRIX[0],
    ];
    const dupAudit = auditVerdictMatrix(withDup);
    expect(dupAudit.ok).toBe(false);
    expect(dupAudit.duplicateRowIds).toEqual(['T1124-1.1']);

    const knownScenarios = new Set(
      TARGET_1124_VERDICT_MATRIX.flatMap((row) => row.scenarioIds).filter(
        (id) => id !== 'graph/loop-wall-budget-exceeded',
      ),
    );
    const missingAudit = auditVerdictMatrix(TARGET_1124_VERDICT_MATRIX, knownScenarios);
    expect(missingAudit.ok).toBe(false);
    expect(missingAudit.missingScenarioIds).toEqual(['graph/loop-wall-budget-exceeded']);
  });

  test('formats a complete markdown parity table including every row ID', () => {
    const markdown = formatVerdictMatrixMarkdown(TARGET_1124_VERDICT_MATRIX);
    for (const row of TARGET_1124_VERDICT_MATRIX) {
      expect(markdown).toContain(`\`${row.rowId}\``);
    }
  });
});
