import { describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as XLSX from 'xlsx';
import { reportFromBoth } from './report-from-both.js';

const table = (os: 'windows' | 'mac', file: string, rows: ReadonlyArray<[string, string]>, numberFormat: 'en-US' | 'de-DE') => ({
  os, file, columns: ['Name', 'Amount'], numberFormat,
  rows: rows.map(([name, amount], index) => ({ values: { Name: name, Amount: amount }, source: { Name: `A${index + 2}`, Amount: `B${index + 2}` } })),
});

describe('reportFromBoth', () => {
  test('keeps paired and lonely rows and computes from both formats', () => {
    const result = reportFromBoth({
      windows: table('windows', 'C:\\a.xlsx', [['Seoul', '1,200.50'], ['Windows only', '10.00']], 'en-US'),
      mac: table('mac', '/tmp/b.xlsx', [['Seoul', '1.000,25'], ['Mac only', '2.00']], 'de-DE'), keyColumn: 'Name', valueColumn: 'Amount',
    });
    expect(result.status).toBe('complete');
    expect(result.rows.map(row => row.status)).toEqual(['paired', 'windows-only', 'mac-only']);
    expect(result.sums).toEqual({ windows: 1210.5, mac: 1002.25, difference: 208.25, windowsRows: 2, macRows: 2 });
    expect(result.independentSums).toEqual({ windows: 1210.5, mac: 1002.25, difference: 208.25 });
    expect(result.rows[0]?.windows?.source).toBe('B2');
  });

  test('does not invent a value when one source is absent', () => {
    const result = reportFromBoth({ windows: table('windows', 'C:\\a.xlsx', [['Seoul', '1,200.50']], 'en-US') });
    expect(result.status).toBe('blocked');
    expect(result.missing).toEqual(['mac']);
    expect(result.reason).toContain('not looked at');
    expect(result.rows).toHaveLength(0);
  });

  test('proposes a shared key and keeps similar names apart', () => {
    const result = reportFromBoth({ windows: table('windows', 'a', [['Seoul', '1']], 'en-US'), mac: table('mac', 'b', [['Seoul branch', '2']], 'de-DE'), valueColumn: 'Amount' });
    expect(result.status).toBe('complete');
    expect(result.keyColumnProposed).toBe(true);
    expect(result.rows.map(row => row.status)).toEqual(['windows-only', 'mac-only']);
  });

  test('writes Mac artifacts and links figures to source cells', () => {
    const root = mkdtempSync(join(tmpdir(), 'winmac-report-'));
    const result = reportFromBoth({
      windows: table('windows', 'C:\\a.xlsx', [['Seoul', '1']], 'en-US'),
      mac: table('mac', '/tmp/b.xlsx', [['Seoul', '2']], 'de-DE'),
      keyColumn: 'Name', valueColumn: 'Amount', output: { markdownPath: join(root, 'report.md'), xlsxPath: join(root, 'report.xlsx') },
    });
    expect(result.markdownPath && result.xlsxPath).toBeTruthy();
    expect(readFileSync(result.markdownPath!, 'utf8')).toContain('[1](file:///C:/a.xlsx#B2)');
    const book = XLSX.readFile(result.xlsxPath!);
    expect(book.Sheets.Report?.B2?.l?.Target).toBe('file:///C:/a.xlsx#B2');
    expect(book.Sheets.Report?.C2?.l?.Target).toBe('file:///tmp/b.xlsx#B2');
  });
});
