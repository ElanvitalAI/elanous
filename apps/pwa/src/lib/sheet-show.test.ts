import { describe, expect, test } from 'bun:test';
import { sheetFromText, sheetToCsv, sheetToTsv } from './rich-widgets';
import { addsUp, grouped, groupedColumns, saysNothing, wholeLines } from './sheet-show';

const columns = (text: string) => { const sheet = sheetFromText(text, 'csv')!; return Object.fromEntries(sheet.columns.map((one, i) => [one.name, groupedColumns(sheet)[i]])); };

describe('a table reads like a table for people', () => {
  test('amounts and counts above 9,999 get separators; years, ids, phones and codes never', () => {
    expect(columns('품목,수량,단가,금액\n망고,473,6335,2996455\n감,189,5877,1110753\n')).toEqual({ 품목: false, 수량: false, 단가: false, 금액: true });
    expect(columns('연도,주문번호,전화번호,상품 코드,우편번호,사용자 ID,매출(원)\n2025,1002345,01012345678,88123,16321,99812,5400000\n2026,1009345,01099345678,88456,17100,90011,6100000\n'))
      .toEqual({ 연도: false, 주문번호: false, 전화번호: false, '상품 코드': false, 우편번호: false, '사용자 ID': false, '매출(원)': true });
    expect(columns('Year,Order ID,userId,Zip,Phone,Order No.,Visitors,Account balance\n2025,55123,81234,94103,4155550100,70001,12000,-15000\n2026,56001,80011,94110,4155550199,70093,9000,20000\n'))
      .toEqual({ Year: false, 'Order ID': false, userId: false, Zip: false, Phone: false, 'Order No.': false, Visitors: true, 'Account balance': true });
    expect(columns('국가,2024년,Paid,날짜값,행\n한국,51000,30000,20261227,100001\n호주,27000,41000,20261228,100002\n일본,12000,100,20261229,100003\n')).toEqual({ 국가: false, '2024년': true, Paid: true, 날짜값: false, 행: false });
    expect(columns('Item,Grid,Volcano\nA,20000,30000\nB,41000,12000\n')).toEqual({ Item: false, Grid: true, Volcano: true });
    expect(columns('월,Mobile,전년도,Phone\n1월,20000,31000,15000\n2월,41000,12000,18000\n')).toEqual({ 월: false, Mobile: true, 전년도: true, Phone: true });
  });

  test('only the whole part of a number is grouped, digits are never lost', () => {
    expect(['2996455', '-12345.6789', '$1234567.5', '(54321)', '12345%', '1,234,567', '999', '12345678901234567890', 'abc 12345'].map(grouped))
      .toEqual(['2,996,455', '-12,345.6789', '$1,234,567.5', '(54,321)', '12,345%', '1,234,567', '999', '12,345,678,901,234,567,890', 'abc 12345']);
  });

  test('no count and no price for one under the items; a real zero stays; copy and downloads keep what was written', () => {
    const text = '품목,수량,단가,금액\n망고,2,10000,20000\n증정품,0,0,0\n소계,0,0,20000\n부가세 10%,0,0,2000\n할인,0,0,0\n총액,0,0,22000\n';
    const sheet = sheetFromText(text, 'csv')!;
    expect(sheet.rows.map((row) => row.map((_, i) => saysNothing(sheet, row, i)))).toEqual([
      [false, false, false, false], [false, false, false, false], [false, true, true, false], [false, true, true, false], [false, false, false, false]]);
    expect(sheet.totals!.map((_, i) => saysNothing(sheet, sheet.totals!, i, true))).toEqual([false, true, true, false]);
    expect(sheetToTsv(sheet)).toBe(text.trim().replace(/,/g, '\t'));
    expect(sheetToCsv(sheet)).toContain('총액,0,0,22000');
    const fees = sheetFromText('항목,요금,면세\n방,100,50\n식사,20,10\n부가세,12,0\n', 'csv')!;
    expect(fees.rows[2]!.map((_, i) => saysNothing(fees, fees.rows[2]!, i))).toEqual([false, false, false]);
  });

  test('years are not added up', () => {
    const sheet = sheetFromText('연도,매출\n2025,10\n2026,20\n', 'csv')!;
    expect([addsUp(sheet, 0), addsUp(sheet, 1)]).toEqual([false, true]);
  });

  test('the box ends where a line ends', () => {
    expect([wholeLines([32, 64, 96, 128], 100), wholeLines([32, 64], 320), wholeLines([400], 320), wholeLines([], 320)]).toEqual([96, 64, 320, 320]);
  });
});
