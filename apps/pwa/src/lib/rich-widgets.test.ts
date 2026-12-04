// DESKTOP-CHAT-RICH-WIDGETS — the sheet reader and the image viewer links. Literal expectations.
import { describe, expect, test } from 'bun:test';
import {
  cellNumber, imageFileName, mcpResultSheets, openInBrowserHref, parseDelimited, sheetFromText, sheetSourceOfLanguage,
  sheetToCsv, sheetToTsv, sortRows,
} from './rich-widgets';

const QUOTE = 'Item,Qty,Unit price,Amount\nDesk,2,"1,200",2400\nChair,4,150,600\n"Lamp, brass",1,85.5,85.5\nTotal,7,,3085.5\n';

describe('sheet reader', () => {
  test('quoted cells, doubled quotes, newlines in quotes, CRLF', () => {
    expect(parseDelimited('a,b\r\n"x ""y""","line1\nline2"\r\n', ',')).toEqual([['a', 'b'], ['x "y"', 'line1\nline2']]);
    expect(parseDelimited('a\tb\n1\t2', '\t')).toEqual([['a', 'b'], ['1', '2']]);
  });

  test('numbers people write', () => {
    expect(cellNumber('1,200')).toBe(1200);
    expect(cellNumber('$12.50')).toBe(12.5);
    expect(cellNumber('(30)')).toBe(-30);
    expect(cellNumber('12%')).toBe(12);
    expect(cellNumber('-4')).toBe(-4);
    expect(cellNumber('Desk')).toBe(null);
    expect(cellNumber('')).toBe(null);
  });

  test('quote.csv: column types, the totals row kept apart and checked against the rows', () => {
    const s = sheetFromText(QUOTE, 'csv', 'quote.csv')!;
    expect(s.columns).toEqual([
      { name: 'Item', type: 'text' }, { name: 'Qty', type: 'number' }, { name: 'Unit price', type: 'number' }, { name: 'Amount', type: 'number' },
    ]);
    expect(s.rows.map((r) => r[0])).toEqual(['Desk', 'Chair', 'Lamp, brass']);
    expect(s.totals).toEqual(['Total', '7', '', '3085.5']);
    expect(s.sums).toEqual([null, 7, 1435.5, 3085.5]);
    expect(s.totalsMismatch).toEqual([false, false, false, false]);
  });

  test('a totals row that does not add up is flagged', () => {
    const s = sheetFromText('Item,Amount\nA,10\nB,20\nTotal,35\n', 'csv')!;
    expect(s.totalsMismatch).toEqual([false, true]);
    expect(s.sums[1]).toBe(30);
  });

  test('no totals row → sums only; dates are dates', () => {
    const s = sheetFromText('Day\tVisits\n2026-12-01\t3\n2026-12-02\t0.1\n2026-12-03\t0.2\n', 'tsv')!;
    expect(s.totals).toBe(undefined);
    expect(s.columns.map((c) => c.type)).toEqual(['date', 'number']);
    expect(s.sums).toEqual([null, 3.3]);
  });

  test('not a table → null (one line, one column)', () => {
    expect(sheetFromText('just a line', 'csv')).toBe(null);
    expect(sheetFromText('a\nb\nc', 'csv')).toBe(null);
  });

  test('sort: numbers as numbers, the totals row never moves; copy and download text', () => {
    const s = sheetFromText(QUOTE, 'csv', 'quote.csv')!;
    expect(sortRows(s, 3, 'desc').map((r) => r[0])).toEqual(['Desk', 'Chair', 'Lamp, brass']);
    expect(sortRows(s, 3, 'asc').map((r) => r[0])).toEqual(['Lamp, brass', 'Chair', 'Desk']);
    expect(sortRows(s, 0, 'asc').map((r) => r[0])).toEqual(['Chair', 'Desk', 'Lamp, brass']);
    expect(sheetToTsv(s)).toBe('Item\tQty\tUnit price\tAmount\nDesk\t2\t1,200\t2400\nChair\t4\t150\t600\nLamp, brass\t1\t85.5\t85.5\nTotal\t7\t\t3085.5');
    expect(sheetToCsv(s)).toBe('﻿Item,Qty,Unit price,Amount\r\nDesk,2,"1,200",2400\r\nChair,4,150,600\r\n"Lamp, brass",1,85.5,85.5\r\nTotal,7,,3085.5');
  });

  test('a formula-looking cell is saved as text (no CSV injection)', () => {
    const s = sheetFromText('Name,Note\nA,=HYPERLINK("x")\nB,-3\n', 'csv')!;
    expect(sheetToCsv(s)).toBe('﻿Name,Note\r\nA,"\'=HYPERLINK(""x"")"\r\nB,-3');
  });

  test('fenced languages and tool resources', () => {
    expect(sheetSourceOfLanguage('csv')).toBe('csv');
    expect(sheetSourceOfLanguage('TSV')).toBe('tsv');
    expect(sheetSourceOfLanguage('json')).toBe(null);
    expect(mcpResultSheets({ content: [
      { type: 'text', text: 'Wrote quote.csv' },
      { type: 'resource', resource: { uri: 'file:///home/me/quote.csv', mimeType: 'text/csv', text: QUOTE } },
      { type: 'resource', resource: { uri: 'file:///home/me/notes.txt', mimeType: 'text/plain', text: 'x' } },
    ] })).toEqual([{ name: 'quote.csv', source: 'csv', text: QUOTE }]);
    expect(mcpResultSheets({ structured: { file: { uri: 'out/visits.tsv', text: 'a\tb\n1\t2' } } }))
      .toEqual([{ name: 'visits.tsv', source: 'tsv', text: 'a\tb\n1\t2' }]);
    expect(mcpResultSheets('plain')).toEqual([]);
  });
});

describe('image viewer links', () => {
  test('open in browser: desktop → built-in browser link; web → the address; data: → none', () => {
    expect(openInBrowserHref('https://cdn.example.com/shot.png', true)).toBe('elanous://open-in-browser?url=https%3A%2F%2Fcdn.example.com%2Fshot.png');
    expect(openInBrowserHref('https://cdn.example.com/shot.png', false)).toBe('https://cdn.example.com/shot.png');
    expect(openInBrowserHref('data:image/png;base64,AAAA', true)).toBe(null);
  });
  test('save file names', () => {
    expect(imageFileName('https://cdn.example.com/a/render%201.webp?x=1', 'image/webp', 0)).toBe('render 1.webp');
    expect(imageFileName('data:image/jpeg;base64,AAAA', 'image/jpeg', 2)).toBe('elanous-image-3.jpg');
    expect(imageFileName('https://example.com/view', 'image/png', 0)).toBe('elanous-image-1.png');
  });
});
