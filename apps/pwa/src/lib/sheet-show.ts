// CHAT-TABLE-FOR-PEOPLE — how a table's cells read on the screen: thousands separators where they help, nothing where a line has nothing to
// say. Only the look: the sheet, its copy and its downloads keep what was written.

import { cellNumber, type Sheet } from './rich-widgets';
import { rowRole } from '../../../../src/widget-sums/grid-sums';

/** A number that names a thing (an id, a code, a phone, a year) is not an amount. The end of a name says what it is: «주문번호» · «Order ID». */
const CODE = /(?:^|[\s_\-./가-힣])(?:번호|코드|아이디|식별자|id|no\.?|number|code|zip|postcode|sku|isbn|barcode|pin)$|^(?:주문|송장|orders?|invoices?|tickets?|#|serial)$/iu;
const CODE_IN_ONE_WORD = /[a-z](?:ID|Id|Code|No|Number)$/u;
/** These can also be the name of an amount («Mobile» sales, «전년도» revenue), so the numbers must look the part. */
const PHONE = /(?:^|[\s_\-./가-힣])(?:전화|연락처|휴대폰|휴대전화|팩스|계좌|phone|tel|mobile|fax|account)$/iu;
const YEAR = /(?:^|[\s_\-./가-힣])(?:연도|년도|year)$|^[년해]$|[a-z]Year$/iu;
const AMOUNT = /금액|합계|소계|총액|비용|매출|이익|급여|잔액|예산|가격|단가|요금|수량|개수|인원|인구|조회|수$|amount|total|cost|price|revenue|sales|profit|budget|balance|salary|quantity|\bqty\b|count|population|views|users|visitors/iu;
const COUNT = /수량|개수|갯수|인원|박수|일수|횟수|\bqty\b|quantity|\bcount\b|\bunits?\b|\bnights?\b|\bdays?\b|\bhours?\b/iu;
const EACH = /단가|시급|개당|1인당|인당|\bunit\s*(?:price|cost)\b|\bprice\b|\beach\b|\brate\b/iu;
const FROM = 10_000; // not-policy: below this a number is read at a glance, so a column of small numbers stays plain

const title = (name: string): string => name.replace(/\s*[([（].*$/u, '').trim();
function namesAThing(sheet: Sheet, at: number): boolean {
  const name = title(sheet.columns[at]!.name), all = (looks: RegExp): boolean => sheet.rows.every((row) => !(row[at] ?? '').trim() || looks.test(row[at]!.trim()));
  return CODE.test(name) || CODE_IN_ONE_WORD.test(name) || (PHONE.test(name) && all(/^\d{8,}$/u)) || (YEAR.test(name) && all(/^[12]\d{3}$/u));
}

/** Per column: its numbers are written with thousands separators. All of a column or none of it. */
export function groupedColumns(sheet: Sheet): boolean[] {
  return sheet.columns.map((column, at) => {
    if (column.type !== 'number' || namesAThing(sheet, at)) return false;
    const cells = sheet.rows.map((row) => (row[at] ?? '').trim()).filter(Boolean);
    const numbers = cells.map((one) => Math.abs(cellNumber(one) ?? 0));
    if (Math.max(0, ...numbers, Math.abs(cellNumber(sheet.totals?.[at] ?? '') ?? 0)) < FROM) return false;
    if (cells.some((one) => /^0\d/u.test(one))) return false;
    if (AMOUNT.test(column.name) || numbers.length < 2) return true;
    // No word helps: numbers that count on by one, or long ones all of one length, are numbers of things (20261228 · 1012345678).
    const next = numbers.length > 2 && numbers.every((one, i) => i === 0 || one === numbers[i - 1]! + 1);
    const long = cells.every((one) => /^\d{8,}$/u.test(one) && one.length === cells[0]!.length);
    return !next && !long;
  });
}

/** «2996455» → «2,996,455»; a sign, money, decimals and % stay where they are. Digits only, so a long number loses none. */
export function grouped(cell: string): string {
  return cell.includes(',') || cellNumber(cell) === null ? cell : cell.replace(/\d+/u, (whole) => whole.replace(/\B(?=(?:\d{3})+$)/gu, ','));
}

/** A line under the items (subtotal, tax, discount, total) has no count and no price for one: the «0» written there says nothing. */
export function saysNothing(sheet: Sheet, row: readonly string[], at: number, isTotals = false): boolean {
  const column = sheet.columns[at];
  if (column?.type !== 'number' || cellNumber(row[at] ?? '') !== 0 || (isTotals && sheet.totalsMismatch[at])) return false;
  const role = rowRole(row.find((cell) => cell.trim() && cellNumber(cell) === null) ?? '');
  if (role !== 'subtotal' && role !== 'tax' && role !== 'discount' && role !== 'total') return false;
  if (!COUNT.test(column.name) && !(EACH.test(column.name) && sheet.columns.some((one) => COUNT.test(one.name)))) return false;
  return row.some((cell, i) => i !== at && sheet.columns[i]?.type === 'number' && !COUNT.test(sheet.columns[i]!.name) && !EACH.test(sheet.columns[i]!.name) && (cellNumber(cell) ?? 0) !== 0);
}

/** Added up, a year or an id means nothing. */
export const addsUp = (sheet: Sheet, at: number): boolean => sheet.sums[at] !== null && !namesAThing(sheet, at);

/** The height that ends at the end of a line: `ends` = where each line ends, `most` = the room there is. */
export function wholeLines(ends: readonly number[], most: number): number {
  let fits = 0;
  for (const end of ends) { if (end > most + 0.5) break; fits = end; }
  return fits || most;
}
