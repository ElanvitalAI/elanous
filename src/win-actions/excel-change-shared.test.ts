import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as XLSX from 'xlsx';
import changeExcel from './excel-change.js';

test('overwriting a shared formula keeps the other translated formulas', () => {
  const dir = mkdtempSync(join(tmpdir(), 'excel-shared-'));
  try {
    const file = join(dir, 'source.xlsx'), out = join(dir, 'output.xlsx');
    const book = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([[1, 2], [3, 4]]), 'Sheet');
    const zip = XLSX.CFB.read(XLSX.write(book, { type: 'buffer', bookType: 'xlsx' }), { type: 'buffer' });
    const part = zip.FileIndex[zip.FullPaths.indexOf('Root Entry/xl/worksheets/sheet1.xml')]!;
    part.content = Buffer.from(Buffer.from(part.content!).toString()
      .replace('<c r="A1"><v>1</v></c>', '<c r="A1"><f t="shared" si="0" ref="A1:B2">SUM(C1,$D$1)</f><v>1</v></c>')
      .replace('<c r="B1"><v>2</v></c>', '<c r="B1"><f t="shared" si="0"/><v>2</v></c>')
      .replace('<c r="A2"><v>3</v></c>', '<c r="A2"><f t="shared" si="0"/><v>3</v></c>')
      .replace('<c r="B2"><v>4</v></c>', '<c r="B2"><f t="shared" si="0"/><v>4</v></c>'));
    part.size = part.content.length;
    writeFileSync(file, XLSX.CFB.write(zip, { type: 'buffer', fileType: 'zip' }));
    const original = readFileSync(file);
    const result = changeExcel({ file, out, overFormula: true, changes: [{ sheet: 'Sheet', cell: 'A1', value: 42 }] });
    expect(result.ok).toBe(true);
    const updated = XLSX.CFB.read(readFileSync(out), { type: 'buffer' });
    const content = Buffer.from(updated.FileIndex[updated.FullPaths.indexOf('Root Entry/xl/worksheets/sheet1.xml')]!.content!).toString();
    expect(content).toContain('<c r="A1"><v>42</v></c>');
    expect(content).toContain('<c r="B1"><f>SUM(D1,$D$1)</f></c>');
    expect(content).toContain('<c r="A2"><f>SUM(C2,$D$1)</f></c>');
    expect(content).toContain('<c r="B2"><f>SUM(D2,$D$1)</f></c>');
    expect(readFileSync(file)).toEqual(original);
    const otherFile = join(dir, 'strings.xlsx'), otherOut = join(dir, 'strings-out.xlsx');
    part.content = Buffer.from(Buffer.from(part.content!).toString().replace('SUM(C1,$D$1)', `IF(A1="A1",'Other Sheet'!B1,$C$1)`));
    part.size = part.content.length;
    writeFileSync(otherFile, XLSX.CFB.write(zip, { type: 'buffer', fileType: 'zip' }));
    const strings = changeExcel({ file: otherFile, out: otherOut, overFormula: true, changes: [{ sheet: 'Sheet', cell: 'A1', value: 42 }] });
    expect(strings.ok).toBe(true);
    const stringsZip = XLSX.CFB.read(readFileSync(otherOut), { type: 'buffer' });
    const stringsContent = Buffer.from(stringsZip.FileIndex[stringsZip.FullPaths.indexOf('Root Entry/xl/worksheets/sheet1.xml')]!.content!).toString();
    expect(stringsContent).toContain(`<c r="B1"><f>IF(B1="A1",'Other Sheet'!C1,$C$1)</f></c>`);
    const spacedFile = join(dir, 'spaced.xlsx'), spacedOut = join(dir, 'spaced-out.xlsx');
    part.content = Buffer.from(Buffer.from(part.content!).toString().replace(`IF(A1="A1",'Other Sheet'!B1,$C$1)`, 'SUM(C1, $D$1)'));
    part.size = part.content.length;
    writeFileSync(spacedFile, XLSX.CFB.write(zip, { type: 'buffer', fileType: 'zip' }));
    const spaced = changeExcel({ file: spacedFile, out: spacedOut, overFormula: true, changes: [{ sheet: 'Sheet', cell: 'A1', value: 42 }] });
    expect(spaced.ok).toBe(true);
    const spacedZip = XLSX.CFB.read(readFileSync(spacedOut), { type: 'buffer' });
    const spacedContent = Buffer.from(spacedZip.FileIndex[spacedZip.FullPaths.indexOf('Root Entry/xl/worksheets/sheet1.xml')]!.content!).toString();
    expect(spacedContent).toContain('<c r="B1"><f>SUM(D1, $D$1)</f></c>');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
