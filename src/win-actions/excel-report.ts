import { copyFileSync, constants } from 'node:fs';
import { extname, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { runExcelReport, type ExcelReport } from '../platform/win-excel-report.js';

// Keep every attempt's original even when attempts start in the same millisecond.
export function report(input: ExcelReport, run: typeof runExcelReport = runExcelReport) {
  let backup: string | undefined;
  try {
    if (!input || typeof input.file !== 'string' || !/\.xlsx$/i.test(input.file)
      || typeof input.sheet !== 'string' || !input.sheet || typeof input.table !== 'string' || !input.table
      || !input.write || !Number.isSafeInteger(input.write.row) || input.write.row <= 0
      || !Number.isSafeInteger(input.write.column) || input.write.column <= 0
      || (typeof input.write.value !== 'string' && (typeof input.write.value !== 'number' || !Number.isFinite(input.write.value)))) {
      return { ok: false, error: { code: 'invalid-input', message: 'Provide a workbook, sheet, table and valid cell change.' } };
    }
    const file = resolve(input.file);
    const ext = extname(file);
    const destination = `${file.slice(0, -ext.length)}.before-${new Date().toISOString().replace(/[:.]/g, '-')}-${randomUUID()}${ext}`;
    copyFileSync(file, destination, constants.COPYFILE_EXCL);
    backup = destination;
    const result = run({ ...input, file });
    if (result.status === 'locked') return { ok: false, error: { code: 'locked', message: 'The workbook is open or locked. Close it and try again.' }, backup };
    if (result.status === 'missing-app') return { ok: false, error: { code: 'missing-excel', message: 'Excel is not installed. Use a computer with Excel or open the workbook in another spreadsheet application.' }, backup };
    return { ok: true, result: { ...result, backup, message: 'The workbook was saved; the original copy is beside it.' } };
  } catch {
    return { ok: false, error: { code: 'report-failed', message: 'The report failed. Check the workbook and the backup before trying again.' }, ...(backup ? { backup } : {}) };
  }
}

export default report;
