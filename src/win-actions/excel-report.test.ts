import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { report } from './excel-report.js';

test('report preserves the original before the Excel save', () => {
  const dir = mkdtempSync(join(tmpdir(), 'excel-report-'));
  try {
    const file = join(dir, 'book.xlsx');
    writeFileSync(file, 'original');
    const result = report({ file, sheet: 'Sheet1', table: 'Sales', write: { row: 1, column: 2, value: 0 } }, job => {
      expect(readFileSync(job.file, 'utf8')).toBe('original');
      writeFileSync(job.file, 'changed');
      return { status: 'saved', table: { name: 'Sales', rows: [['Amount'], [7]] }, hash: { algorithm: 'sha256', digest: 'fake' } };
    });
    expect(result.ok).toBe(true);
    if (!result.ok || !result.result) throw Error('expected saved result');
    expect(readFileSync(result.result.backup, 'utf8')).toBe('original');
    expect(readFileSync(file, 'utf8')).toBe('changed');
    expect(result.result.table.rows).toEqual([['Amount'], [7]]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('report distinguishes missing Excel from a locked workbook', () => {
  const dir = mkdtempSync(join(tmpdir(), 'excel-report-'));
  try {
    const file = join(dir, 'book.xlsx'); writeFileSync(file, 'original');
    const job = { file, sheet: 'Sheet1', table: 'Sales', write: { row: 1, column: 1, value: 3 } };
    const missing = report(job, () => ({ status: 'missing-app', route: 'card' }));
    const locked = report(job, () => ({ status: 'locked', route: 'retry-later' }));
    if (!('error' in missing) || !('error' in locked)) throw Error('expected failure results');
    expect(missing.error?.code).toBe('missing-excel');
    expect(locked.error?.code).toBe('locked');
    expect(readFileSync(file, 'utf8')).toBe('original');
    expect(missing.backup).not.toBe(locked.backup);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
