// DESKTOP-CHAT-RICH-WIDGETS round 2 — workbooks as sheets. The .xlsx/.xls bytes are made here from data (no binary fixture).
import { describe, expect, test } from 'bun:test';
import * as XLSX from 'xlsx';
import { SHEET_MAX_ROWS, sheetFromText } from './rich-widgets';
import { base64ToBytes, fileNameOfUri, googleSheetLink, mcpResultWorkbooks, sheetToXlsx, workbookFromBook, workbookFromBytes } from './workbook';

const QUOTE: Array<Array<string | number>> = [
  ['Item', 'Qty', 'Unit price', 'Amount'],
  ['Booth space 3x3m', 1, 2400000, 2400000],
  ['Wall graphics', 6, 180000, 1080000],
  ['Total', 7, '', 3480000],
];

function book(bookType: 'xlsx' | 'biff8'): Uint8Array {
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(QUOTE), 'Quote');
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([['only one cell']]), 'Notes');
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([['Date', 'Session'], ['2027-01-04', 'Opening']]), 'Schedule');
  return new Uint8Array(XLSX.write(wb, { type: 'array', bookType }) as ArrayBuffer);
}

describe('workbook reader', () => {
  test('.xlsx: every tab; a tab with no table is null; numbers typed; the totals row checked', async () => {
    const wb = await workbookFromBytes(book('xlsx'), 'kd-booth-quote.xlsx');
    expect(wb.tabs.map((t) => [t.name, t.sheet?.name ?? null])).toEqual([
      ['Quote', 'kd-booth-quote · Quote'], ['Notes', null], ['Schedule', 'kd-booth-quote · Schedule'],
    ]);
    const quote = wb.tabs[0]!.sheet!;
    expect(quote.columns.map((c) => c.type)).toEqual(['text', 'number', 'number', 'number']);
    expect(quote.totals).toEqual(['Total', '7', '', '3480000']);
    expect(quote.totalsMismatch).toEqual([false, false, false, false]);
    expect(wb.tabs[2]!.sheet!.columns.map((c) => c.type)).toEqual(['date', 'text']);
  });

  test('legacy .xls (BIFF8) reads the same', async () => {
    const wb = await workbookFromBytes(book('biff8'), 'old.xls');
    expect(wb.tabs[0]!.sheet!.rows.map((r) => r[0])).toEqual(['Booth space 3x3m', 'Wall graphics']);
  });

  test('Download xlsx: number cells stay numbers, edits and the totals row included', async () => {
    const s = sheetFromText('Item,Amount\nDesk,"1,200"\nChair,600\nTotal,"1,800"\n', 'csv', 'quote.csv')!;
    const bytes = await sheetToXlsx(s);
    const back = XLSX.read(bytes, { type: 'array' });
    expect(back.SheetNames).toEqual(['quote']);
    const ws = back.Sheets.quote!;
    expect([ws.A1?.v, ws.B2?.v, ws.B2?.t, ws.A4?.v, ws.B4?.v]).toEqual(['Item', 1200, 'n', 'Total', 1800]);
  });
});

describe('workbook limits and number formats', () => {
  test('a tiny file declaring a huge range reads only the cells the sheet can show', async () => {
    const ws = XLSX.utils.aoa_to_sheet([['Item', 'Amount'], ['Desk', 10], ['Chair', 20]]);
    ws['!ref'] = 'A1:XFD1048576'; // the largest range a sheet can declare (17 billion cells)
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Bomb');
    const read = workbookFromBook(XLSX, wb, 'bomb.xlsx');
    const s = read.tabs[0]!.sheet!;
    expect([s.columns.length, s.rows.length, s.truncated]).toEqual([60, 2, true]);
    expect(s.rows[1]!.slice(0, 2)).toEqual(['Chair', '20']);
  });

  test('more columns than the sheet keeps → cut, and it says so (CSV too)', () => {
    const wide = [Array.from({ length: 61 }, (_, i) => `c${i}`), Array.from({ length: 61 }, (_, i) => String(i))].map((r) => r.join(',')).join('\n');
    const s = sheetFromText(wide, 'csv')!;
    expect([s.columns.length, s.truncated]).toEqual([60, true]);
    expect(sheetFromText('a,b\n1,2\n', 'csv')!.truncated).toBe(false);
  });

  test('a sparse sheet: data far down still reads; rows past the read limit are flagged as cut', async () => {
    const ws = XLSX.utils.aoa_to_sheet([['Item', 'Amount']]);
    XLSX.utils.sheet_add_aoa(ws, [['Desk', 10]], { origin: 'A1000' });
    XLSX.utils.sheet_add_aoa(ws, [['Far', 1]], { origin: `A${SHEET_MAX_ROWS + 500}` });
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Sparse');
    const s = (await workbookFromBytes(new Uint8Array(XLSX.write(wb, { type: 'array', bookType: 'xlsx' }) as ArrayBuffer), 'sparse.xlsx')).tabs[0]!.sheet!;
    expect([s.rows.map((r) => r[0]), s.truncated]).toEqual([['Desk'], true]);
  });

  test('more rows than the sheet keeps → cut, and it says so', async () => {
    const aoa: Array<Array<string | number>> = [['N', 'V'], ...Array.from({ length: SHEET_MAX_ROWS + 10 }, (_, i) => [`r${i}`, i])];
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(aoa), 'Big');
    const s = (await workbookFromBytes(new Uint8Array(XLSX.write(wb, { type: 'array', bookType: 'xlsx' }) as ArrayBuffer), 'big.xlsx')).tabs[0]!.sheet!;
    expect([s.rows.length, s.truncated]).toEqual([SHEET_MAX_ROWS, true]);
  });

  test('Download xlsx: a percent cell is the same value Excel shows (12% → 0.12 as a percent); currency → its number', async () => {
    const s = sheetFromText('Item,Share,Price\nA,12%,$5\nB,88%,$7\n', 'csv', 'mix.csv')!;
    const ws = XLSX.read(await sheetToXlsx(s), { type: 'array', cellNF: true }).Sheets.mix!;
    expect([ws.B2?.v, ws.B2?.z, ws.C2?.v, ws.B3?.v]).toEqual([0.12, '0.##%', 5, 0.88]);
  });
});

describe('where a workbook comes from', () => {
  test('a tool result resource with a workbook type or extension and base64 bytes', () => {
    const data = Buffer.from(book('xlsx')).toString('base64');
    expect(mcpResultWorkbooks({ content: [
      { type: 'text', text: 'Wrote the quote' },
      { type: 'resource', resource: { uri: 'file:///work/kd%20quote.xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', blob: data } },
      { type: 'resource', resource: { uri: 'file:///work/old.xls', blob: 'AAAA' } },
      { type: 'resource', resource: { uri: 'file:///work/a.png', mimeType: 'image/png', blob: 'AAAA' } },
      { type: 'resource', resource: { uri: 'file:///work/b.xlsx', text: 'not bytes' } },
    ] })).toEqual([{ name: 'kd quote.xlsx', data }, { name: 'old.xls', data: 'AAAA' }]);
    expect(Array.from(base64ToBytes('AQID'))).toEqual([1, 2, 3]);
    expect(mcpResultWorkbooks({ resource: { uri: 'https://files.example.com/report.xlsx?download=1#top', blob: 'AAAA' } }))
      .toEqual([{ name: 'report.xlsx', data: 'AAAA' }]);
    expect(mcpResultWorkbooks([{ uri: 'file:///work/bad%E0%A4%A.xlsx', blob: 'AAAA' }, { uri: 'file:///work/ok.xls', blob: 'BBBB' }]))
      .toEqual([{ name: 'bad%E0%A4%A.xlsx', data: 'AAAA' }, { name: 'ok.xls', data: 'BBBB' }]);
    expect([fileNameOfUri(''), fileNameOfUri('C:\\work\\q%201.xlsx'), fileNameOfUri('https://x.example/a/b.xls?x=1')]).toEqual(['', 'q 1.xlsx', 'b.xls']);
  });

  test('Google Sheets links: id, tab, whole-workbook export; other links are not sheets', () => {
    expect(googleSheetLink('https://docs.google.com/spreadsheets/d/1AbC_d-9/edit#gid=42')).toEqual({
      id: '1AbC_d-9', gid: '42',
      exportUrl: 'https://docs.google.com/spreadsheets/d/1AbC_d-9/export?format=xlsx',
      openUrl: 'https://docs.google.com/spreadsheets/d/1AbC_d-9/edit#gid=42',
    });
    expect(googleSheetLink('https://docs.google.com/spreadsheets/u/0/d/XYZ/edit')?.id).toBe('XYZ');
    expect(googleSheetLink('https://docs.google.com/spreadsheets/d/e/2PACX/pubhtml')).toBe(null);
    expect(googleSheetLink('https://docs.google.com/document/d/XYZ/edit')).toBe(null);
    expect(googleSheetLink('http://docs.google.com/spreadsheets/d/XYZ/edit')).toBe(null);
    expect(googleSheetLink('https://evil.example/spreadsheets/d/XYZ')).toBe(null);
    expect(googleSheetLink('not a url')).toBe(null);
  });
});
