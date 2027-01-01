// DESKTOP-CHAT-RICH-WIDGETS — the sheet reader and the image viewer links. Literal expectations.
import { describe, expect, test } from 'bun:test';
import {
  cellNumber, chartPlan, compactNumber, editSheet, filterOrder, imageFileName, mcpResultSheets, niceTicks, sortOrder, openInBrowserHref, chatLinkHref, projectFileSrc, parseDelimited, sheetFromText, sheetSourceOfLanguage,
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

  test('one row and a total that is not its sum is flagged, made and edited; a right bill with tax is not', () => {
    const one = sheetFromText('품목,금액\n사과,100\n합계,900\n', 'csv')!;
    expect(one.totalsMismatch).toEqual([false, true]);
    expect(editSheet(one, 0, 1, '900').totalsMismatch).toEqual([false, false]);
    expect(editSheet(one, 0, 1, '800').totalsMismatch).toEqual([false, true]);
    const bill = sheetFromText('품목,수량,단가,금액\n사과,2,100,200\n배,3,100,300\n소계,0,0,500\n부가세 10%,0,0,50\n합계,0,0,550\n', 'csv')!;
    expect(bill.totalsMismatch).toEqual([false, false, false, false]);
    expect(sheetFromText('품목,수량,단가,금액\n사과,2,100,200\n배,3,100,300\n소계,0,0,500\n부가세 10%,0,0,50\n합계,0,0,560\n', 'csv')!.totalsMismatch[3]).toBe(true);
  });

  test('«총액» is the total line, and lines that say a sum again are not added a second time', () => {
    const text = '품목,수량,단가,금액\n망고,2,100,200\n감,3,100,300\n소계,0,0,500\n부가세 10%,0,0,50\n총액,0,0,550\n';
    const right = sheetFromText(text, 'csv')!;
    expect(right.totals).toEqual(['총액', '0', '0', '550']);
    expect(right.totalsMismatch).toEqual([false, false, false, false]);
    const wrong = sheetFromText(text.replace('550', '560'), 'csv')!;
    expect([wrong.totalsMismatch[3], wrong.sums[3]]).toEqual([true, 550]);
    // No total line: the card adds the rows itself, the subtotal in the middle only once.
    expect(sheetFromText('품목,금액\n사과,100\n소계,100\n배,200\n', 'csv')!.sums).toEqual([null, 300]);
    expect(sheetFromText('품목,금액\n평균대,100\n배,200\n', 'csv')!.sums).toEqual([null, 300]);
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
  test('answer links (DESKTOP-DIRECTOR-CHAT): desktop web link → built-in browser · shell origin, other schemes and the web stay', () => {
    expect(chatLinkHref('https://www.figma.com/design/abc', true, 'http://127.0.0.1:31415')).toBe('elanous://open-in-browser?url=https%3A%2F%2Fwww.figma.com%2Fdesign%2Fabc');
    expect(chatLinkHref('http://127.0.0.1:31415/app/work', true, 'http://127.0.0.1:31415')).toBe('http://127.0.0.1:31415/app/work');
    expect(chatLinkHref('https://www.figma.com/design/abc', false, 'http://127.0.0.1:31415')).toBe('https://www.figma.com/design/abc');
    expect(chatLinkHref('mailto:a@example.com', true)).toBe('mailto:a@example.com');
    expect(chatLinkHref(undefined, true)).toBe(undefined);
  });
  test('a file the turn wrote (DESKTOP-DIRECTOR-CHAT): file:// · drive path → the daemon project-file door · root-relative stays web', () => {
    expect(projectFileSrc('file:///data/project/shot.png')).toBe('/v1/project-files/raw?path=%2Fdata%2Fproject%2Fshot.png');
    expect(projectFileSrc('/Users/me/seat/shots/board.png')).toBe(null);
    expect(projectFileSrc('file:///Users/me/seat/mock.html')).toBe('/v1/project-files/raw?path=%2FUsers%2Fme%2Fseat%2Fmock.html');
    expect(projectFileSrc('C:\\work\\shot.jpg')).toBe('/v1/project-files/raw?path=C%3A%5Cwork%5Cshot.jpg');
    expect(projectFileSrc('/v1/media/abc.png')).toBe(null);
    expect(projectFileSrc('/Users/me/seat/.env')).toBe(null);
    expect(projectFileSrc('https://cdn.example.com/a.png')).toBe(null);
    expect(projectFileSrc('shots/board.png')).toBe(null);
    // a root-relative web address stays a web address (review 44679)
    expect(projectFileSrc('/assets/logo.png')).toBe(null);
    expect(projectFileSrc('/docs/manual.html')).toBe(null);
    expect(projectFileSrc('/tmp/logo.png')).toBe(null);
    expect(projectFileSrc('file:///home/me/w/a.pdf')).toBe('/v1/project-files/raw?path=%2Fhome%2Fme%2Fw%2Fa.pdf');
    expect(chatLinkHref('file:///Users/me/seat/mock.html', true, 'https://hq.example:31416')).toBe('elanous://open-in-browser?url=' + encodeURIComponent('https://hq.example:31416/v1/project-files/raw?path=%2FUsers%2Fme%2Fseat%2Fmock.html'));
    expect(chatLinkHref('file:///Users/me/seat/mock.html', false, 'https://hq.example:31416')).toBe('/v1/project-files/raw?path=%2FUsers%2Fme%2Fseat%2Fmock.html');
    expect(chatLinkHref('/docs/manual.html', true, 'https://hq.example:31416')).toBe('/docs/manual.html');
  });
  test('save file names', () => {
    expect(imageFileName('https://cdn.example.com/a/render%201.webp?x=1', 'image/webp', 0)).toBe('render 1.webp');
    expect(imageFileName('data:image/jpeg;base64,AAAA', 'image/jpeg', 2)).toBe('elanous-image-3.jpg');
    expect(imageFileName('https://example.com/view', 'image/png', 0)).toBe('elanous-image-1.png');
  });
});

describe('sheet round 2: search · edit · chart', () => {
  test('search: every word, all columns or one; indices keep the original rows', () => {
    const s = sheetFromText(QUOTE, 'csv', 'quote.csv')!;
    expect(filterOrder(s, '', null)).toEqual([0, 1, 2]);
    expect(filterOrder(s, 'LAMP', null)).toEqual([2]);
    expect(filterOrder(s, '600', null)).toEqual([1]);
    expect(filterOrder(s, '600', 0)).toEqual([]);
    expect(filterOrder(s, 'brass lamp', 0)).toEqual([2]);
    expect(sortOrder(s, [0, 2], 3, 'asc')).toEqual([2, 0]);
  });

  test('edit a cell: the totals check re-runs; editing the totals row itself', () => {
    const s = sheetFromText(QUOTE, 'csv', 'quote.csv')!;
    const wrong = editSheet(s, 1, 3, '700');
    expect(wrong.rows[1]).toEqual(['Chair', '4', '150', '700']);
    expect(wrong.sums[3]).toBe(3185.5);
    expect(wrong.totalsMismatch).toEqual([false, false, false, true]);
    expect(s.rows[1]![3]).toBe('600');
    const fixed = editSheet(wrong, -1, 3, '3185.5');
    expect(fixed.totals).toEqual(['Total', '7', '', '3185.5']);
    expect(fixed.totalsMismatch).toEqual([false, false, false, false]);
    expect(editSheet(s, 0, 1, 'two').columns[1]).toEqual({ name: 'Qty', type: 'text' });
  });

  test('a totals row that cannot be checked is never «matches»', () => {
    const s = sheetFromText(QUOTE, 'csv', 'quote.csv')!;
    expect(s.totalsChecked).toBe(2);
    const words = editSheet(s, -1, 3, 'see below');
    expect([words.totalsMismatch[3], words.totalsChecked]).toEqual([true, 1]);
    const noNumbers = sheetFromText('Item,Amount\nA,ten\nB,twenty\nTotal,30\n', 'csv')!;
    expect([noNumbers.columns[1]!.type, noNumbers.totalsMismatch, noNumbers.totalsChecked, noNumbers.totalsUnchecked]).toEqual(['text', [false, false], 0, [1]]);
    const partly = editSheet(s, 0, 1, 'two');
    expect([partly.columns[1]!.type, partly.totalsChecked, partly.totalsUnchecked, partly.totalsMismatch]).toEqual(['text', 1, [1], [false, false, false, false]]);
  });

  test('a filtered export leaves the totals row out', () => {
    const s = sheetFromText(QUOTE, 'csv', 'quote.csv')!;
    const kept = filterOrder(s, 'desk', null).map((i) => s.rows[i]!);
    expect(sheetToTsv(s, kept, false)).toBe('Item\tQty\tUnit price\tAmount\nDesk\t2\t1,200\t2400');
    expect(sheetToCsv(s, kept, false)).toBe('\uFEFFItem,Qty,Unit price,Amount\r\nDesk,2,"1,200",2400');
  });

  test('chart plan: labelled rows → bars; a date column → a line in date order; non-numbers counted', () => {
    const s = sheetFromText(QUOTE, 'csv', 'quote.csv')!;
    expect(chartPlan(s, s.rows, 3)).toEqual({
      kind: 'bar', valueColumn: 3, labelColumn: 0, skipped: 0, cut: false,
      points: [{ label: 'Desk', value: 2400 }, { label: 'Chair', value: 600 }, { label: 'Lamp, brass', value: 85.5 }],
    });
    expect(chartPlan(s, s.rows, 0)).toBe(null);
    const t = sheetFromText('Day,Visits\n2026-12-03,5\n2026-12-01,3\n2026-12-02,\n', 'csv')!;
    expect(chartPlan(t, t.rows, 1)).toEqual({
      kind: 'line', valueColumn: 1, labelColumn: 0, skipped: 1, cut: false,
      points: [{ label: '2026-12-01', value: 3 }, { label: '2026-12-03', value: 5 }],
    });
  });

  test('clean ticks and axis numbers', () => {
    expect(niceTicks(85.5, 2400)).toEqual([0, 1000, 2000, 3000]);
    expect(niceTicks(3, 5)).toEqual([0, 2, 4, 6]);
    expect(niceTicks(-30, 70)).toEqual([-50, -25, 0, 25, 50, 75]);
    expect(compactNumber(2400)).toBe('2,400');
    expect(compactNumber(12500)).toBe('12.5K');
    expect(compactNumber(3_400_000)).toBe('3.4M');
  });
});
