import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runExcelReport } from '../../../platform/win-excel-report.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'OFFICE-RELAY-EXCEL-COM-STEP',
  title: 'Extract an Excel table and save one cell with a file hash',
  async run(ctx) {
    const file = join(ctx.universeRoot, 'report.xlsx');
    const job = { file, sheet: 'Inventory', table: 'Stock', write: { row: 2, column: 2, value: 7 } };
    // The fake COM device stores its single named table as JSON bytes.
    writeFileSync(file, '[["Item","Qty"],["Pen",3]]');
    const receipt = runExcelReport(job, request => {
      assert.equal(request.sheet, 'Inventory');
      assert.equal(request.table, 'Stock');
      const cells = JSON.parse(readFileSync(request.file, 'utf8'));
      const rows = structuredClone(cells);
      const { row, column, value } = request.write;
      cells[row - 1][column - 1] = value;
      writeFileSync(request.file, JSON.stringify(cells));
      return { status: 'saved', rows };
    });
    assert.equal(receipt.status, 'saved');
    assert.deepEqual(receipt.table, { name: 'Stock', rows: [['Item', 'Qty'], ['Pen', 3]] });
    assert.equal(readFileSync(file, 'utf8'), '[["Item","Qty"],["Pen",7]]');
    assert.deepEqual(receipt.hash, {
      algorithm: 'sha256', digest: 'aab2bb0474dd679e05c7da0f484441f49a360e5d2cb2f6aa019b783573e8fdf3',
    });
    ctx.recorder.event('excel.hash', receipt.hash);
    const missing = runExcelReport(job, () => ({ status: 'missing-app' }));
    const locked = runExcelReport(job, () => ({ status: 'locked' }));
    assert.deepEqual(missing, { status: 'missing-app', route: 'card' });
    assert.deepEqual(locked, { status: 'locked', route: 'retry-later' });
    ctx.recorder.event('excel.routes', { missing, locked });
    return { ok: true };
  },
}];
