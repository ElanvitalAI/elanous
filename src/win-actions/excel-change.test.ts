import { test, expect } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as XLSX from 'xlsx';
import changeExcel from './excel-change.js';

test('changes values while preserving the source and skips formulas unless requested', () => {
  const dir = mkdtempSync(join(tmpdir(), 'excel-change-'));
  try {
    const file = join(dir, 'in.xlsx'), out = join(dir, 'out.xlsx'), out2 = join(dir, 'out2.xlsx');
    const book = XLSX.utils.book_new();
    const sheet = XLSX.utils.aoa_to_sheet([[1, 2], [3, 4]]);
    sheet.B2 = { t: 'n', f: 'A1+1', v: 2 };
    XLSX.utils.book_append_sheet(book, sheet, '보고 서');
    XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([['untouched']]), 'Other');
    XLSX.writeFile(book, file);
    const source = readFileSync(file);
    const result = changeExcel({ file, out, changes: [{ sheet: '보고 서', cell: 'A1', value: 12 }, { sheet: '보고 서', cell: 'B2', value: 20 }] });
    expect(result.ok).toBe(true);
    if (!result.ok) throw Error(result.error?.message);
    expect(result.result?.skipped).toEqual([{ sheet: '보고 서', cell: 'B2' }]);
    expect(readFileSync(file)).toEqual(source);
    const updated = XLSX.readFile(out);
    expect(updated.Sheets['보고 서']?.A1?.v).toBe(12);
    const archive = XLSX.CFB.read(readFileSync(out), { type: 'buffer' });
    const part = archive.FileIndex[archive.FullPaths.indexOf('Root Entry/xl/worksheets/sheet1.xml')];
    const xml = Buffer.from(part!.content!).toString();
    expect(xml).toContain('<f>A1+1</f>');
    expect(xml).toContain('<c r="B2"><f>A1+1</f></c>');
    expect(updated.Sheets.Other?.A1?.v).toBe('untouched');
    const overwrite = changeExcel({ file, out: out2, overFormula: true, changes: [{ sheet: '보고 서', cell: 'B2', value: 20 }] });
    expect(overwrite.ok).toBe(true);
    expect(XLSX.readFile(out2).Sheets['보고 서']?.B2?.v).toBe(20);
    expect(XLSX.readFile(out2).Sheets['보고 서']?.B2?.f).toBeUndefined();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
