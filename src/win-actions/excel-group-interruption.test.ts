import { expect, test } from 'bun:test';
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync, watch } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as XLSX from 'xlsx';
import group from './excel-group.js';

test('interruption after staging preserves the source and a retry makes a complete workbook', async () => {
  const root = mkdtempSync(join(tmpdir(), 'excel-group-cut-'));
  try {
    const file = join(root, 'sales.xlsx');
    const source = XLSX.utils.book_new();
    const rows: unknown[][] = [['Branch', 'Month', 'Amount']];
    // source: EXCEL-SUMMARY-BY-GROUP done-when (1000 rows)
    for (let i = 0; i < 1000; i++) rows.push(['A', 'January', 1]);
    XLSX.utils.book_append_sheet(source, XLSX.utils.aoa_to_sheet(rows), 'Sales');
    XLSX.writeFile(source, file);
    const original = readFileSync(file);
    const input = { file, rows: 'Branch', columns: 'Month', value: 'Amount', how: 'sum' };
    const child = spawn(process.execPath, [join(process.cwd(), 'src/win-actions/excel-group.ts')], { stdio: ['pipe', 'ignore', 'pipe'] });
    let interrupted = false;
    const watcher = watch(root, (_event, filename) => {
      if (!interrupted && filename?.toString().endsWith('.tmp')) { interrupted = true; child.kill(); }
    });
    child.stdin.end(JSON.stringify(input));
    const result = await new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve, reject) => {
      child.once('error', reject);
      child.once('exit', (code, signal) => resolve({ code, signal }));
    }).finally(() => watcher.close());
    expect(interrupted).toBe(true);
    expect(result.code === 0 && result.signal === null).toBe(false);
    expect(readFileSync(file)).toEqual(original);
    expect(readdirSync(root).filter(name => name.endsWith('.xlsx'))).toEqual(['sales.xlsx']);
    const retry = group(input);
    if (!retry.ok) throw Error(retry.error.message);
    const output = XLSX.readFile(retry.result.file);
    expect(output.Sheets['요약']!.C3.v).toBe(1000);
    expect(readFileSync(file)).toEqual(original);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
