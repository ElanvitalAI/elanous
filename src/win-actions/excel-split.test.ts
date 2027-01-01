import { test, expect } from 'bun:test';
import { mkdtempSync, mkdirSync, readdirSync, rmSync, watch } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as XLSX from 'xlsx';
import splitExcel from './excel-split.js';
import { spawn } from 'node:child_process';

const script = join(import.meta.dir, 'excel-split.ts');
function start(input: unknown) {
  const child = spawn(process.execPath, [script], { stdio: ['pipe', 'pipe', 'pipe'] });
  let output = '';
  child.stdout.setEncoding('utf8'); child.stdout.on('data', chunk => { output += chunk; });
  const stdout = new Promise<string>((resolve, reject) => { child.stdout.once('end', () => resolve(output)); child.stdout.once('error', reject); });
  const exited = new Promise<number | null>((resolve, reject) => { child.once('error', reject); child.once('exit', resolve); });
  child.stdin.end(JSON.stringify(input));
  return { child, stdout, exited };
}

test('repeated splits do not overwrite and invalid sums fail without output', () => {
  const root = mkdtempSync(join(tmpdir(), 'split-'));
  try {
    const file = join(root, 'source.xlsx'), outputDir = join(root, 'out'); mkdirSync(outputDir);
    const book = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([['Team', 'Amount'], ['A', 0]]), 'Data'); XLSX.writeFile(book, file);
    const input = { file, outputDir, sheet: 'Data', teamColumn: 'Team', sumColumn: 'Amount' };
    const first = splitExcel(input), second = splitExcel(input);
    expect(first.ok).toBe(true); expect(second.ok).toBe(true);
    const dirs = readdirSync(outputDir);
    expect(dirs).toHaveLength(2);
    for (const dir of dirs) expect(readdirSync(join(outputDir, dir))).toEqual(['A.xlsx']);
    expect(splitExcel({ ...input, sumColumn: 'missing' }).ok).toBe(false);
    expect(readdirSync(outputDir)).toHaveLength(2);
    expect(splitExcel({ ...input, file: join(root, 'missing.xlsx') }).ok).toBe(false);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('decimal amounts of mixed teams are split', () => {
  const root = mkdtempSync(join(tmpdir(), 'split-decimals-'));
  try {
    const file = join(root, 'source.xlsx'), outputDir = join(root, 'out'); mkdirSync(outputDir);
    const book = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([['Team', 'Amount'], ['A', 0.1], ['B', 0.2], ['A', 0.3], ['B', 1234567.89], ['A', -0.7]]), 'Data');
    XLSX.writeFile(book, file);
    const split = splitExcel({ file, outputDir, sheet: 'Data', teamColumn: 'Team', sumColumn: 'Amount' });
    expect(split).toMatchObject({ ok: true, result: { sourceRows: 5, files: [{ team: 'A', rows: 3 }, { team: 'B', rows: 2 }] } });
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('concurrent processes publish isolated complete runs', async () => {
  const root = mkdtempSync(join(tmpdir(), 'split-parallel-'));
  try {
    const file = join(root, 'source.xlsx'), outputDir = join(root, 'out'); mkdirSync(outputDir);
    const book = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([['Team', 'Amount'], ['A', 3], ['B', 4]]), 'Data'); XLSX.writeFile(book, file);
    const input = { file, outputDir, sheet: 'Data', teamColumn: 'Team', sumColumn: 'Amount' };
    const a = start(input), b = start(input);
    expect(await Promise.all([a.exited, b.exited])).toEqual([0, 0]);
    const responses = await Promise.all([a.stdout, b.stdout]);
    for (const text of responses) {
      const response = JSON.parse(text);
      expect(response.ok).toBe(true);
      expect(response.result.files.map((x: { team: string }) => x.team)).toEqual(['A', 'B']);
      for (const item of response.result.files) {
        const sheet = XLSX.readFile(item.file).Sheets.Data!;
        expect(sheet.A2.v).toBe(item.team);
        expect(sheet['!ref']).toBe('A1:B2');
      }
    }
    expect(readdirSync(outputDir)).toHaveLength(2);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('interrupted staging is not published and a retry succeeds', async () => {
  const root = mkdtempSync(join(tmpdir(), 'split-interrupted-'));
  try {
    const file = join(root, 'source.xlsx'), outputDir = join(root, 'out'); mkdirSync(outputDir);
    const book = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([['Team', 'Amount'], ['A', 3], ['B', 4]]), 'Data'); XLSX.writeFile(book, file);
    const input = { file, outputDir, sheet: 'Data', teamColumn: 'Team', sumColumn: 'Amount' };
    const child = start(input);
    const watcher = watch(outputDir, (_event, name) => { if (name?.startsWith('.excel-split-')) child.child.kill('SIGSTOP'); });
    try {
      await new Promise<void>((resolve, reject) => {
        watcher.on('change', (_event, name) => { if (name?.toString().startsWith('.excel-split-')) resolve(); });
        child.exited.then(() => reject(Error('process exited before staging was observed')), reject);
      });
      child.child.kill('SIGKILL'); await child.exited;
    } finally { watcher.close(); }
    expect(readdirSync(outputDir).every(name => name.startsWith('.excel-split-'))).toBe(true);
    const retry = splitExcel(input);
    expect(retry.ok).toBe(true);
    if (!retry.ok || !retry.result) throw Error('retry did not return files');
    expect(retry.result.files.map(item => XLSX.readFile(item.file).Sheets.Data!.A2.v)).toEqual(['A', 'B']);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
