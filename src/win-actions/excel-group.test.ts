import { test, expect } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as XLSX from 'xlsx';
import group from './excel-group.js';
import { runAction } from './run.js';

test('group preserves the source and writes auditable monthly sums including empty months', () => {
  const root = mkdtempSync(join(tmpdir(), 'excel-group-'));
  try {
    const file = join(root, 'sales.xlsx');
    const source = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(source, XLSX.utils.aoa_to_sheet([
      ['Branch', 'Month', 'Amount'],
      ['A*"', new Date(Date.UTC(2025, 0, 1)), 7],
      ['B', new Date(Date.UTC(2025, 2, 1)), 3],
      ['A*"', new Date(Date.UTC(2025, 2, 1)), 'not a number'],
    ]), 'Sales');
    XLSX.writeFile(source, file);
    const before = readFileSync(file);
    const result = group({ file, rows: 'Branch', columns: { field: 'Month', group: 'month' }, value: 'Amount', how: 'sum' });
    expect(result.ok).toBe(true);
    if (!result.ok || !result.result) throw Error('Expected a grouped workbook');
    expect(readFileSync(file)).toEqual(before);
    expect(result.result.excludedRows).toEqual([4]);
    const output = XLSX.readFile(result.result.file);
    expect(output.SheetNames).toContain('Sales');
    expect(XLSX.utils.sheet_to_json(output.Sheets.Sales!, { header: 1, raw: true })).toEqual(XLSX.utils.sheet_to_json(XLSX.read(before, { type: 'buffer' }).Sheets.Sales!, { header: 1, raw: true }));
    const summary = output.Sheets['요약']!;
    expect(summary.B2.v).toBe(7);
    expect(summary.B2.f).toContain('SUMIFS');
    expect(summary.B2.f).toContain('"=A~*"""');
    expect(summary.C2.v).toBe(0);
    expect(summary.C2.f).toContain('SUMIFS');
    expect(summary.E4.v).toBe(10);
    expect(summary.E4.f).toBeTruthy();
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('shipped action groups 1000 sales and checks every formula cell and total', async () => {
  const root = mkdtempSync(join(tmpdir(), 'excel-group-entry-'));
  try {
    const file = join(root, 'sales.xlsx');
    const source = XLSX.utils.book_new();
    // source: EXCEL-SUMMARY-BY-GROUP done-when (1000 rows)
    const data: unknown[][] = [['Branch', 'Month', 'Amount']];
    for (let i = 0; i < 1000; i++) data.push([i % 2 ? 'B' : 'A*"', new Date(Date.UTC(2025, i % 4 < 2 ? 0 : 2, 1)), 1]);
    XLSX.utils.book_append_sheet(source, XLSX.utils.aoa_to_sheet(data), 'Sales');
    XLSX.writeFile(source, file);
    const response = await runAction('excel.group', { file, rows: 'Branch', columns: { field: 'Month', group: 'month' }, value: 'Amount', how: 'sum' }, { root: process.cwd(), configRoot: root, yes: true, log: () => {} });
    expect(response.ok).toBe(true);
    const envelope = response.result as { ok: boolean; result: { file: string; sourceSum: number } };
    expect(envelope.result.sourceSum).toBe(1000);
    const sheet = XLSX.readFile(envelope.result.file).Sheets['요약']!;
    for (const [address, expected] of Object.entries({ B2: 250, C2: 0, D2: 250, E2: 500, B3: 250, C3: 0, D3: 250, E3: 500, B4: 500, C4: 0, D4: 500, E4: 1000 })) {
      expect({ address, value: sheet[address]?.v }).toEqual({ address, value: expected });
      expect(sheet[address]?.f).toBeTruthy();
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('count and average exclude text and calculate weighted totals by quarter and year', () => {
  const root = mkdtempSync(join(tmpdir(), 'excel-group-average-'));
  try {
    const file = join(root, 'sales.xlsx');
    const book = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([
      ['Branch', 'Date', 'Amount'],
      ['A', new Date(Date.UTC(2024, 0, 1)), 2],
      ['A', new Date(Date.UTC(2024, 0, 2)), 4],
      ['B', new Date(Date.UTC(2024, 6, 1)), 9],
      ['B', new Date(Date.UTC(2024, 6, 2)), '9'],
      ['A', new Date(Date.UTC(2025, 0, 1)), 5],
    ]), 'Sales');
    XLSX.writeFile(book, file);
    for (const [how, period, expected] of [['count', 'quarter', 4], ['average', 'year', 5]] as const) {
      const result = group({ file, rows: 'Branch', columns: { field: 'Date', group: period }, value: 'Amount', how });
      if (!result.ok) throw Error(result.error.message);
      expect(result.result.excludedRows).toEqual([5]);
      const sheet = XLSX.readFile(result.result.file).Sheets['요약']!;
      const range = XLSX.utils.decode_range(sheet['!ref']!);
      const grand = sheet[XLSX.utils.encode_cell(range.e)]!;
      expect(grand.v).toBe(expected);
      expect(grand.f).toBeTruthy();
      expect(sheet.B2.f).toContain('SUMPRODUCT');
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('early 1900 dates use the correct Excel serial and error cells are excluded', () => {
  const root = mkdtempSync(join(tmpdir(), 'excel-group-1900-'));
  try {
    const file = join(root, 'sales.xlsx');
    const book = XLSX.utils.book_new();
    const sheet = XLSX.utils.aoa_to_sheet([['Branch', 'Date', 'Amount'], ['A', 1, 3]]);
    XLSX.utils.book_append_sheet(book, sheet, 'Sales');
    XLSX.writeFile(book, file);
    const input = { file, rows: 'Branch', columns: { field: 'Date', group: 'month' as const }, value: 'Amount', how: 'sum' as const };
    const result = group(input);
    if (!result.ok) throw Error(result.error.message);
    const output = XLSX.readFile(result.result.file).Sheets['요약']!;
    expect(output.B2.f).toContain('>=\"&1');
    sheet.C2 = { t: 'e', v: 7 };
    XLSX.writeFile(book, file);
    const withError = group(input);
    if (!withError.ok) throw Error(withError.error.message);
    expect(withError.result.excludedRows).toEqual([2]);
    const errorBook = XLSX.readFile(withError.result.file);
    expect(errorBook.Sheets.Sales!.C2.t).toBe('e');
    expect(errorBook.Sheets['요약']!.B2.v).toBe(0);
    expect(errorBook.Sheets['요약']!.B2.f).toContain("'요약 계산'!$A$2:$A$2");
    expect(errorBook.Sheets['요약 계산']!.A2.f).toContain("'Sales'!C2");
    expect(errorBook.Workbook!.Sheets![1]!.Hidden).toBe(1);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('concurrent requests keep the source and produce separate complete results', async () => {
  const root = mkdtempSync(join(tmpdir(), 'excel-group-concurrent-'));
  try {
    const file = join(root, 'sales.xlsx');
    const book = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([['Branch', 'Month', 'Amount'], ['A', 'January', 5]]), 'Sales');
    XLSX.writeFile(book, file);
    const before = readFileSync(file);
    const input = { file, rows: 'Branch', columns: 'Month', value: 'Amount', how: 'sum' };
    const options = { root: process.cwd(), configRoot: root, yes: true, log: () => {} };
    const responses = await Promise.all([runAction('excel.group', input, options), runAction('excel.group', input, options)]);
    expect(responses.map(x => x.ok)).toEqual([true, true]);
    const paths = responses.map(x => (x.result as { result: { file: string } }).result.file);
    expect(paths[0]).not.toBe(paths[1]);
    for (const path of paths) expect(XLSX.readFile(path).Sheets['요약']!.C3.v).toBe(5);
    expect(readFileSync(file)).toEqual(before);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('month grouping respects the workbook 1904 date system', () => {
  const root = mkdtempSync(join(tmpdir(), 'excel-group-1904-'));
  try {
    const file = join(root, 'sales.xlsx');
    const book = XLSX.utils.book_new();
    book.Workbook = { WBProps: { date1904: true } };
    XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([['Branch', 'Date', 'Amount'], ['A', 0, 3]]), 'Sales');
    XLSX.writeFile(book, file);
    const result = group({ file, rows: 'Branch', columns: { field: 'Date', group: 'month' }, value: 'Amount', how: 'sum' });
    if (!result.ok) throw Error(result.error.message);
    const sheet = XLSX.readFile(result.result.file).Sheets['요약']!;
    expect(sheet.B1.v).toBe('1904-01');
    expect(sheet.B2.v).toBe(3);
    expect(sheet.B2.f).toContain('>=\"&0');
    expect(sheet.B2.f).toContain('<\"&31');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('a mixture of numeric values, text and Excel errors has a traceable correct sum and numeric count', () => {
  const root = mkdtempSync(join(tmpdir(), 'excel-group-mixed-'));
  try {
    const file = join(root, 'sales.xlsx');
    const book = XLSX.utils.book_new();
    const sheet = XLSX.utils.aoa_to_sheet([['Branch', 'Period', 'Amount'], ['A', 'Jan', 4], ['A', 'Jan', 2], ['A', 'Jan', '8'], ['A', 'Jan', 0]]);
    sheet.C5 = { t: 'e', v: 7 };
    XLSX.utils.book_append_sheet(book, sheet, 'Sales');
    XLSX.writeFile(book, file);
    for (const [how, expected] of [['sum', 6], ['count', 2], ['average', 3]] as const) {
      const result = group({ file, rows: 'Branch', columns: 'Period', value: 'Amount', how });
      if (!result.ok) throw Error(result.error.message);
      expect(result.result.excludedRows).toEqual([4, 5]);
      const output = XLSX.readFile(result.result.file);
      expect(output.Sheets['요약']!.B2.v).toBe(expected);
      expect(output.Sheets['요약']!.C3.v).toBe(expected);
      if (how !== 'count') expect(output.Sheets['요약']!.B2.f).toContain("'요약 계산'!$A$2:$A$5");
      if (how !== 'sum') expect(output.Sheets['요약']!.B2.f).toContain("ISNUMBER('Sales'!$C$2:$C$5)");
      expect(output.Sheets['요약 계산']!.A5.f).toContain("'Sales'!C5");
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
});
