import { describe, expect, test } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { SheetWidget } from './SheetWidget';

const BILL = '품목,수량,단가,금액\n망고,473,6335,2996455\n감,189,5877,1110753\n소계,0,0,4107208\n부가세 10%,0,0,410721\n총액,0,0,4517929\n';
const cells = (html: string, part: string): string[][] => [...html.split(`<${part}`)[1]!.split(`</${part}>`)[0]!.matchAll(/<tr.*?<\/tr>/gu)]
  .map(([line]) => [...line.matchAll(/<t[dh].*?<\/t[dh]>/gu)].map(([one]) => one.replace(/<[^>]*>/gu, '')));

describe('the table in the chat is for people', () => {
  const html = renderToStaticMarkup(<SheetWidget text={BILL} source="csv" />);
  test('separators, empty cells under the items, no type marks', () => {
    expect(cells(html, 'thead')).toEqual([['품목', '수량', '단가', '금액']]);
    expect(cells(html, 'tbody')).toEqual([['망고', '473', '6335', '2,996,455'], ['감', '189', '5877', '1,110,753'], ['소계', '', '', '4,107,208'], ['부가세 10%', '', '', '410,721']]);
    expect(cells(html, 'tfoot')).toEqual([['총액', '', '', '4,517,929']]);
    expect(html.match(/<tfoot[^>]*font-semibold/gu)?.length).toBe(1);
  });
  test('the download keeps what was written', () => {
    expect(decodeURIComponent(/href="data:text\/csv[^"]*"/u.exec(html)![0])).toContain('총액,0,0,4517929');
  });
  test('a year column has no sum under it', () => {
    expect(cells(renderToStaticMarkup(<SheetWidget text={'항목,연도,매출\n가,2025,54000\n나,2026,61000\n'} source="csv" />), 'tfoot')).toEqual([['Sum', '', '115,000']]);
    expect(cells(renderToStaticMarkup(<SheetWidget text={'연도,매출\n2025,54000\n2026,61000\n'} source="csv" />), 'tfoot')).toEqual([['Sum', '115,000']]);
  });
});
