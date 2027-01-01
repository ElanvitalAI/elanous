import { expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as XLSX from 'xlsx';
import changeExcel from './excel-change.js';

test('existing destination and invalid input fail without changing either file', () => {
  const dir = mkdtempSync(join(tmpdir(), 'excel-boundary-'));
  try {
    const file = join(dir, 'form.xlsx'), out = join(dir, 'out.xlsx');
    const book = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([[1]]), 'Sheet');
    XLSX.writeFile(book, file);
    const source = readFileSync(file);
    const changes = [{ sheet: 'Sheet', cell: 'A1', value: 2 }];
    expect(changeExcel({ file, out, changes }).ok).toBe(true);
    const first = readFileSync(out);
    expect(changeExcel({ file, out, changes }).ok).toBe(false);
    expect(readFileSync(out)).toEqual(first);
    expect(readFileSync(file)).toEqual(source);
    const invalidOut = join(dir, 'invalid.xlsx');
    expect(changeExcel({ file, out: invalidOut, changes: [{ sheet: 'Sheet', cell: 'A1', value: '\u0000' }] }).ok).toBe(false);
    expect(existsSync(invalidOut)).toBe(false);
    expect(changeExcel({ file, out: file, changes }).ok).toBe(false);
    expect(readFileSync(file)).toEqual(source);
    writeFileSync(join(dir, 'broken.xlsx'), 'broken');
    expect(changeExcel({ file: join(dir, 'broken.xlsx'), out: invalidOut, changes }).ok).toBe(false);
    expect(existsSync(invalidOut)).toBe(false);
    const encrypted = Buffer.from(source);
    const end = encrypted.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
    const central = encrypted.readUInt32LE(end + 16);
    encrypted.writeUInt16LE(encrypted.readUInt16LE(central + 8) | 1, central + 8);
    const encryptedPath = join(dir, 'encrypted.xlsx'); writeFileSync(encryptedPath, encrypted);
    const encryptedResult = changeExcel({ file: encryptedPath, out: invalidOut, changes });
    expect(encryptedResult.ok).toBe(false);
    expect(encryptedResult.error?.message).toContain('Encrypted');
    expect(existsSync(invalidOut)).toBe(false);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
