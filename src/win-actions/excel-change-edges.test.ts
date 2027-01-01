import { test, expect } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as XLSX from 'xlsx';
import changeExcel from './excel-change.js';

function fixture(file: string, alter: (xml: string) => string) {
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([[1, 2], [3, 4]]), 'Sheet');
  const c = XLSX.CFB.read(XLSX.write(book, { type: 'buffer', bookType: 'xlsx' }), { type: 'buffer' });
  const sheet = c.FileIndex[c.FullPaths.indexOf('Root Entry/xl/worksheets/sheet1.xml')]!;
  sheet.content = Buffer.from(alter(Buffer.from(sheet.content!).toString())); sheet.size = sheet.content.length;
  writeFileSync(file, XLSX.CFB.write(c, { type: 'buffer', fileType: 'zip' }));
}
test('new row and cell expand the used range', () => {
  const dir = mkdtempSync(join(tmpdir(), 'excel-change-edge-'));
  try {
    const file = join(dir, 'in.xlsx'), out = join(dir, 'out.xlsx');
    fixture(file, x => x);
    const result = changeExcel({ file, out, changes: [{ sheet: 'Sheet', cell: 'C4', value: 'new' }] });
    expect(result.ok).toBe(true);
    const sheet = XLSX.readFile(out).Sheets.Sheet!;
    expect(sheet.C4?.v).toBe('new');
    expect(sheet['!ref']).toBe('A1:C4');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
test('self-closing cells do not hide later cells', () => {
  const dir = mkdtempSync(join(tmpdir(), 'excel-self-closing-'));
  try {
    const file = join(dir, 'in.xlsx'), out = join(dir, 'out.xlsx');
    fixture(file, x => x.replace('<c r="A1"><v>1</v></c>', '<c r="A1"/>'));
    const result = changeExcel({ file, out, changes: [{ sheet: 'Sheet', cell: 'B1', value: 19 }] });
    expect(result.ok).toBe(true);
    const archive = XLSX.CFB.read(readFileSync(out), { type: 'buffer' });
    const content = Buffer.from(archive.FileIndex[archive.FullPaths.indexOf('Root Entry/xl/worksheets/sheet1.xml')]!.content!).toString();
    expect(content).toContain('<c r="A1"/>');
    expect(content).toContain('<c r="B1"><v>19</v></c>');
    expect(content.match(/r="B1"/g)).toHaveLength(1);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
test('protected sheets and partial array formula edits fail without output', () => {
  const dir = mkdtempSync(join(tmpdir(), 'excel-change-edge-'));
  try {
    const file = join(dir, 'in.xlsx'), out = join(dir, 'out.xlsx');
    fixture(file, x => x.replace('</sheetData>', '</sheetData><sheetProtection/>'));
    const original = readFileSync(file);
    const protectedResult = changeExcel({ file, out, changes: [{ sheet: 'Sheet', cell: 'A1', value: 8 }] });
    expect(protectedResult.ok).toBe(false);
    expect(protectedResult.error?.message).toContain('Protected');
    expect(readFileSync(file)).toEqual(original);
    expect(existsSync(out)).toBe(false);
    fixture(file, x => x.replace('<c r="A1"><v>1</v></c>', '<c r="A1"><f t="array" ref="A1:B2">ROW()</f><v>1</v></c>'));
    const skippedOut = join(dir, 'skipped.xlsx');
    const skipped = changeExcel({ file, out: skippedOut, changes: [{ sheet: 'Sheet', cell: 'B2', value: 8 }] });
    expect(skipped.ok).toBe(true);
    expect(skipped.result?.skipped).toEqual([{ sheet: 'Sheet', cell: 'B2' }]);
    const archive = XLSX.CFB.read(readFileSync(skippedOut), { type: 'buffer' });
    const sheetPart = archive.FileIndex[archive.FullPaths.indexOf('Root Entry/xl/worksheets/sheet1.xml')]!;
    const written = Buffer.from(sheetPart.content!).toString();
    expect(written).toContain('<c r="B2"></c>');
    expect(written).toContain('<c r="A2"></c>');
    const groupResult = changeExcel({ file, out, overFormula: true, changes: [{ sheet: 'Sheet', cell: 'B2', value: 8 }] });
    expect(groupResult.ok).toBe(false);
    expect(groupResult.error?.message).toContain('formula group');
    expect(existsSync(out)).toBe(false);
    fixture(file, x => x.replace('<c r="A1"><v>1</v></c>', '<c r="A1"><f t="dataTable" ref="A1:B2"/><v>1</v></c>'));
    const tableOut = join(dir, 'table.xlsx');
    const table = changeExcel({ file, out: tableOut, changes: [{ sheet: 'Sheet', cell: 'A2', value: 8 }] });
    expect(table.ok).toBe(true);
    expect(table.result?.skipped).toEqual([{ sheet: 'Sheet', cell: 'A2' }]);
    const tableArchive = XLSX.CFB.read(readFileSync(tableOut), { type: 'buffer' });
    const tablePart = tableArchive.FileIndex[tableArchive.FullPaths.indexOf('Root Entry/xl/worksheets/sheet1.xml')]!;
    expect(Buffer.from(tablePart.content!).toString()).toContain('<c r="B2"></c>');
    const tableOverride = changeExcel({ file, out, overFormula: true, changes: [{ sheet: 'Sheet', cell: 'B2', value: 8 }] });
    expect(tableOverride.ok).toBe(false);
    expect(existsSync(out)).toBe(false);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
