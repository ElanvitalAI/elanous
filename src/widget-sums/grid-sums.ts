// WIDGET-SUMS — the arithmetic of a table an AI wrote: rows (count × price, parts that make a total, shares, growth) and the lines under
// them (subtotal, tax, discount, total, average). Pure and small: the chat page and the check of a finished answer use the same reading.

export interface GridNumber { readonly value: number; readonly digits: number; readonly unit: string }
/** `should` null: the number is not confirmed and the parts do not say what it should be. */
export interface GridFault { readonly row: number; readonly column: number; readonly said: number; readonly should: number | null; readonly digits: number }
export type RowRole = 'item' | 'subtotal' | 'tax' | 'discount' | 'total' | 'average' | 'other';

const NUMBER = /^([-+−(]?)\s*([$€£¥₩]|USD|KRW|EUR|JPY)?\s*([-−]?)(\d{1,3}(?:,\d{3})+|\d+)(\.\d+)?\s*([^\d\s,.()][^\d,()]*)?(\))?$/iu;
const NOTHING = /^[-–—]?$|^(?:n\/?a|없음)$/iu;
const bare = (cell: string): string => cell.replace(/\*\*|__|`/gu, '').trim();
export function gridNumber(cell: string): GridNumber | null {
  const found = NUMBER.exec(bare(cell));
  if (!found) return null;
  const [, before = '', money = '', sign = '', whole = '', part = '', after = '', closed] = found;
  if ((before === '(') !== (closed === ')')) return null;
  const value = Number(whole.replace(/,/gu, '') + part);
  return Number.isFinite(value) ? { value: /[-−(]/u.test(before + sign) ? -value : value, digits: Math.max(0, part.length - 1), unit: (money || after.trim()).toLowerCase().replace(/\s+/gu, ' ') } : null;
}

const TOTAL = /^(?:(?:grand|overall|final)\s+)?(?:totals?|sum|amount due|total (?:due|amount|cost|price|bill))(?:\b|$)|^(?:총\s*)?합\s*계|^총\s*(?:계|합|액|금액|비용|매출|결제|지출|청구)|^계$|^(?:최종|결제|청구)\s*(?:금액|합계)|^合計|^总计/iu;
const SUBTOTAL = /^sub-?\s?total|^소\s*계|^공급\s*가액|^小計/iu;
const TAX = /부가(?:가치)?세|^세금|봉사료|\bvat\b|\bgst\b|(?:^|\s)tax\b|service charge/iu;
const DISCOUNT = /할인|쿠폰|\bdiscount\b|\bcoupon\b/iu;
const AVERAGE = /평균|\baverage\b|\bavg\b|\bmean\b/iu;
const OTHER = /^(?:최대|최소|최고|최저|중앙값|max|min|median)/iu;
export function rowRole(label: string): RowRole {
  const text = bare(label).replace(/^[\s:·]+|[\s:]+$/gu, '');
  if (SUBTOTAL.test(text)) return 'subtotal';
  // «Total before the discount» is a total, not a discount.
  if (TOTAL.test(text) || /(?:합계|총액|최종\s*금액)$/u.test(text) || /\btotal (?:before|after)\b/iu.test(text)) return 'total';
  if (AVERAGE.test(text)) return 'average';
  if (OTHER.test(text)) return 'other';
  if (text.length <= 24 && TAX.test(text)) return 'tax'; // not-policy: a line of a bill, not a sentence about tax
  if (text.length <= 24 && DISCOUNT.test(text)) return 'discount'; // not-policy: same
  return 'item';
}

const COUNT = /수량|개수|갯수|인원|시간|박수|일수|횟수|\bqty\b|quantity|\bcount\b|\bunits?\b|\bhours?\b|\bnights?\b|\bdays?\b|\bpeople\b/iu;
const EACH = /단가|시급|개당|1인당|인당|\bunit\s*(?:price|cost)\b|\bprice\b|\beach\b|\brate\b|가격|요금/iu;
const AMOUNT = /금액|합계|소계|총액|비용|매출|급여|\bamount\b|\btotal\b|\bsubtotal\b|\bcost\b|\brevenue\b|\bsum\b/iu;
const WHOLE = /^(?:합\s*계|총\s*계|총합|계|소계|총점|row\s*)?(?:totals?|sum)?$/iu;
const SHARE = /비중|구성비|점유|\bshare\b|% of/iu;
const GROWTH = /증감\s*[률율]|성장률|증가율|상승률|\bgrowth\b|change\s*\(?%/iu;
const MEAN = /평균|\bavg\b|\baverage\b|\bmean\b/iu;
const LEFT_OVER = /남은|잔액|잔여|잔고|누적|\bbalance\b|\bremaining\b|cumulative|running total/iu;
const PER_ONE = /단가|시급|[당]\s*(?:비용|금액|요금|가격|단가|매출|급여)?(?:\s*\(.*)?$|\bper\b|\bunit\s*(?:price|cost)\b/iu;
const NOT_ADDED = /[율률](?:\s|\(|$)|\brate\b|순위|\brank\b|번호|^no\.?$|^#$|연도|\byear\b|평균|\bavg\b|\baverage\b|평점|환율|온도|나이|\bage\b/iu;

type Rule = { readonly target: number; readonly known: boolean; readonly of: (row: readonly (number | null)[], at: number) => number | null };
/** Written with so many digits, the two are the same number: one step of the last digit is rounding, whole numbers must agree. */
const near = (said: number, should: number, digits: number): boolean => {
  const off = Math.abs(said - should), dust = Math.max(1, Math.abs(should)) * 1e-9;
  return off <= dust || ((digits > 0 || !Number.isInteger(Number(should.toFixed(6)))) && off <= 10 ** -digits + dust);
};
const MOST_COLUMNS = 14; // not-policy: every pair of columns is tried; a wider table is only added up
const MOST_ROWS = 2_000; // not-policy: a longer table is cut by the chat as well

export interface GridCheck { readonly faults: readonly GridFault[]; readonly checked: number; /** The rows an added-up line stands for, without the lines between. */ readonly roles: readonly RowRole[]; /** «row:column» (rows without the header) of the cells under the rows that were really looked at. */ readonly judged: ReadonlySet<string> }

/** `cells`: header first. Faults carry the row and column in `cells`. */
export function checkGrid(cells: readonly (readonly string[])[]): GridCheck {
  const head = cells[0] ?? [], body = cells.slice(1);
  if (body.length < 2 || head.length < 2 || body.length > MOST_ROWS) return { faults: [], checked: 0, roles: [], judged: new Set() };
  const read = body.map((row) => head.map((_, at) => gridNumber(row[at] ?? '')));
  const label = body.map((row, index) => row.find((cell, at) => !read[index]![at] && !NOTHING.test(bare(cell))) ?? '');
  const roles = label.map(rowRole);
  // After a subtotal a line with a rate is made of the lines above it, whatever it is called.
  for (let row = 1, under = false; row < roles.length; row += 1) { under ||= roles[row - 1] === 'subtotal' || roles[row - 1] === 'total'; if (under && roles[row] === 'item' && /\d\s*%/u.test(label[row]!)) roles[row] = 'tax'; }
  const items = roles.flatMap((role, at) => (role === 'item' ? [at] : []));
  if (items.length < 2) return { faults: [], checked: 0, roles, judged: new Set() };
  const columns = head.map((name, at) => {
    const filled = items.filter((row) => !NOTHING.test(bare(body[row]![at] ?? '')));
    const numbers = filled.flatMap((row) => (read[row]![at] ? [read[row]![at]!] : []));
    const units = new Set(numbers.map((one) => one.unit).filter(Boolean));
    return { name: bare(name), numeric: numbers.length >= 1 && numbers.length * 2 >= filled.length && units.size <= 1, whole: numbers.length === filled.length, unit: [...units][0] ?? '', digits: Math.max(0, ...numbers.map((one) => one.digits)),
      numbers, // 1, 2, 3 … is a number of the row, not an amount
      serial: numbers.length > 2 && at === 0 && numbers.every((one, index) => one.value === numbers[0]!.value + index) };
  });
  const value = read.map((row) => row.map((one) => one?.value ?? null));
  const numeric = columns.flatMap((one, at) => (one.numeric && !one.serial ? [at] : []));
  const has = (pattern: RegExp): boolean => numeric.some((at) => pattern.test(columns[at]!.name));
  const percent = (at: number): boolean => columns[at]!.unit === '%' || /(?:^|[^\d\s])\s*%/u.test(columns[at]!.name) || GROWTH.test(columns[at]!.name) || (SHARE.test(columns[at]!.name) && columns[at]!.numbers.some((one) => one.value > 1));
  const added = (at: number): boolean => !percent(at) && !NOT_ADDED.test(columns[at]!.name) && !LEFT_OVER.test(columns[at]!.name) && !PER_ONE.test(columns[at]!.name) && !(EACH.test(columns[at]!.name) && !AMOUNT.test(columns[at]!.name) && has(COUNT));
  const faults = new Map<string, GridFault>();
  const judged = new Set<string>();
  let checked = 0;
  const put = (row: number, column: number, should: number | null, digits: number): void => {
    const said = read[row]![column]!.value, key = `${row}:${column}`, first = faults.get(key)?.said ?? said;
    const rounded = should === null ? null : Number(should.toFixed(digits));
    faults.set(key, { row: row + 1, column, said: first, should: rounded, digits });
    if (rounded !== null) value[row]![column] = rounded;
  };

  const lineRule = new Map<number, Rule>();
  // Rows: which columns are made of the others. What most rows say, or what the headings say.
  const totalOf = (at: number): number => items.reduce((sum, row) => sum + (value[row]![at] ?? 0), 0);
  if (numeric.length <= MOST_COLUMNS) for (const target of numeric) {
    const rules: Rule[] = [], name = columns[target]!.name, others = numeric.filter((at) => at !== target);
    const pair = (a: number, b: number, known: boolean, sum: (x: number, y: number) => number | null): void => { rules.push({ target, known, of: (row) => { const x = row[a] ?? null, y = row[b] ?? null; return x === null || y === null ? null : sum(x, y); } }); };
    for (const a of others) for (const b of others) {
      if (a >= b && !(a > b && percent(target))) continue;
      const right = target > a && target > b;
      if (percent(target)) {
        if (percent(a) || percent(b)) continue;
        if (a < b) pair(a, b, GROWTH.test(name) && others.length === 2, (x, y) => (x ? ((y - x) / Math.abs(x)) * 100 : null));
        if (right && !SHARE.test(name)) pair(a, b, false, (x, y) => (y ? (x / y) * 100 : null));
        continue;
      }
      const known = AMOUNT.test(name) && ((COUNT.test(columns[a]!.name) && EACH.test(columns[b]!.name)) || (COUNT.test(columns[b]!.name) && EACH.test(columns[a]!.name)));
      if (known || right) pair(a, b, known, (x, y) => (percent(a) !== percent(b) ? (x * y) / 100 : x * y));
      if (right && !percent(a) && !percent(b)) { pair(a, b, false, (x, y) => x - y); pair(a, b, false, (x, y) => y - x); }
    }
    const parts = others.filter((at) => added(at) && at < target && !WHOLE.test(columns[at]!.name));
    if (parts.length > 1 && !percent(target)) rules.push({ target, known: WHOLE.test(name) && !has(COUNT), of: (row) => (parts.some((at) => row[at] !== null) ? parts.reduce((sum, at) => sum + (row[at] ?? 0), 0) : null) });
    if (percent(target)) for (const a of others) if (added(a)) rules.push({ target, known: SHARE.test(name) && others.filter(added).length === 1, of: (row) => { const sum = totalOf(a), one = row[a] ?? null; return one === null || !sum ? null : (one / sum) * 100; } });
    const share = /(\d+(?:\.\d+)?)\s*%/u.exec(name); // «fee (1.5%)»: that part of a column before it
    if (share) for (const a of others) if (a < target && added(a)) rules.push({ target, known: false, of: (row) => (row[a] === null ? null : (row[a]! * Number(share[1])) / 100) });
    if (parts.length > 1 && MEAN.test(name)) rules.push({ target, known: true, of: (row) => (parts.every((at) => row[at] !== null) ? parts.reduce((sum, at) => sum + row[at]!, 0) / parts.length : null) });
    // Year after year: the growth of a row is measured against the row above it.
    if (percent(target) || GROWTH.test(name)) for (const a of others) if (added(a)) rules.push({ target, known: GROWTH.test(name) && others.filter(added).length === 1, of: (row, at) => {
      const before = items.includes(at - 1) ? value[at - 1]![a] ?? null : null, now = row[a] ?? null;
      return before && now !== null ? ((now - before) / Math.abs(before)) * 100 : null;
    } });
    const digits = columns[target]!.digits;
    let best: { rule: Rule; held: number; asked: number } | null = null;
    for (const rule of rules) {
      let held = 0, asked = 0;
      for (const row of items) {
        const said = value[row]![target] ?? null, should = rule.of(value[row]!, row);
        if (said === null || should === null) continue;
        asked += 1;
        if (near(said, should, read[row]![target]!.digits)) held += 1;
      }
      if (asked && (!best || Number(rule.known) * 0.25 + held / asked > Number(best.rule.known) * 0.25 + best.held / best.asked)) best = { rule, held, asked };
    }
    if (!best) continue;
    const { rule, held, asked } = best;
    const sure = rule.known ? held * 2 >= asked : held >= 3 && held / asked >= 0.7; // not-policy: how many rows must agree before the others are called wrong
    if (sure) {
      lineRule.set(target, rule);
      for (const row of items) {
        const said = value[row]![target] ?? null, should = rule.of(value[row]!, row);
        if (said === null || should === null) continue;
        checked += 1;
        // A rate of numbers that stand in full beside it has one right last digit.
        const last = read[row]![target]!.digits, exact = percent(target) && last > 0 && numeric.every((at) => at === target || percent(at) || columns[at]!.digits === 0);
        if (exact ? Math.abs(said - should) > 0.501 * 10 ** -last : !near(said, should, last)) put(row, target, should, Math.max(digits, read[row]![target]!.digits));
      }
      // A rate in the total line is the rate of the totals, never their sum; it is checked after the totals below.
    } else if (rule.known && held > 0) for (const row of items) { // no row fits: the headings were misread, the numbers are not wrong
      const said = value[row]![target] ?? null, should = rule.of(value[row]!, row);
      if (said !== null && should !== null && !near(said, should, read[row]![target]!.digits)) put(row, target, null, digits);
    }
  }

  // Lines under the rows.
  const rate = (row: number): number | null => { const found = /(\d+(?:\.\d+)?)\s*%/u.exec(label[row]!); return found ? Number(found[1]) / 100 : null; };
  for (const at of numeric) {
    const column = columns[at]!, plus = added(at);
    let open = 0, count = 0, tax = 0, less = 0, sum = 0, group = 0, unsure = false;
    for (let row = 0; row < body.length; row += 1) {
      const said = value[row]![at] ?? null, role = roles[row]!;
      const cell = read[row]![at];
      const digits = Math.max(column.digits, cell?.digits ?? 0);
      const settle = (candidates: readonly number[], should: number | null): void => {
        checked += 1;
        if (!unsure) judged.add(`${row}:${at}`);
        const slack = cell!.digits < column.digits ? cell!.digits : digits;
        const rounding = column.digits > 0 ? 10 ** -column.digits * 0.5 * Math.sqrt(count) : 0;
        if (candidates.some((one) => near(said!, one, slack) || Math.abs(said! - one) <= rounding)) return;
        put(row, at, unsure ? null : should, digits);
      };
      if (role === 'item') {
        if (faults.get(`${row}:${at}`)?.should === null) unsure = true;
        if (said === null) { if (!NOTHING.test(bare(body[row]![at] ?? ''))) unsure = true; continue; }
        sum += said; group += said; count += 1; open += 1; continue;
      }
      if (said === null || !cell || role === 'other') continue;
      // 0 or 1 under the counts of a bill only fills the cell; the line speaks in another column.
      if (Math.abs(said) <= 1 && Math.abs(said) !== Math.abs(sum) && numeric.some((one) => one !== at && Math.abs(value[row]![one] ?? 0) > 1)) { judged.add(`${row}:${at}`); continue; }
      if (role === 'average') { if (count) settle([sum / count], sum / count); continue; }
      if (!plus) {
        // A rate, a price for one or a balance is no sum: only a rate whose parts stand beside it can be wrong here.
        if (role !== 'total') continue;
        if (!percent(at)) { // a price for one in the total line lies among the prices above it
          const all = items.flatMap((one) => value[one]![at] ?? []);
          if (all.length > 1 && said >= Math.min(...all) && said <= Math.max(...all)) judged.add(`${row}:${at}`);
          continue;
        }
        if (percent(at) && Math.abs(sum - 100) <= 1) { settle([100, sum], 100); continue; } // not-policy: shares rounded one by one
        const line = value[row]!, others = numeric.filter((one) => one !== at && !percent(one)), x = line[others[0] ?? -1] ?? null, y = line[others[1] ?? -1] ?? null;
        if (GROWTH.test(column.name) && others.length === 2 && x && y !== null) settle([sum, sum / Math.max(1, count), ((y - x) / Math.abs(x)) * 100], ((y - x) / Math.abs(x)) * 100);
        continue;
      }
      if (role === 'subtotal') { settle([group, sum, sum - less], open === count ? sum - less : group); group = 0; open = 0; continue; }
      // A line with its own rate («VAT 10%», «overhead 6%») is that part of what stands above it. Which of the lines above is not always said.
      if (role === 'tax' || role === 'discount') {
        const part = rate(row), sign = role === 'discount' && said < 0 ? -1 : 1;
        if (part !== null && !COUNT.test(column.name)) { const bases = [...new Set([sum, sum - less, sum + tax, sum + tax - less])]; settle(bases.map((one) => one * part * sign), bases.length === 1 ? sum * part * sign : null); }
        const now = value[row]![at] ?? 0;
        if (role === 'tax') tax += now; else less += Math.abs(now);
        continue;
      }
      // «Sales − fee = net» may hold in the total line to the last unit where the rounded rows do not.
      const across = lineRule.get(at)?.of(value[row]!, row) ?? null;
      settle([...(across === null || COUNT.test(column.name) ? [] : [across]), sum + tax - less, ...(tax && !roles.slice(0, row).includes('subtotal') ? [sum - less] : [])], sum + tax - less);
      sum = value[row]![at] ?? sum; tax = 0; less = 0; group = 0;
    }
  }
  return { faults: [...faults.values()], checked, roles, judged };
}
