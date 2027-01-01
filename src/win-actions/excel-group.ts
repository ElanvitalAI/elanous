import { closeSync, openSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, basename, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import * as XLSX from 'xlsx';

type Period = 'month' | 'quarter' | 'year';
type Input = { file: string; rows: string; columns: string | { field: string; group: Period }; value: string; how: 'sum' | 'count' | 'average' };
type Bucket = { sum: number; count: number };
const numberCell = (value: number, formula: string): XLSX.CellObject => ({ t: 'n', v: value, f: formula });
const excelDate = (date: Date) => Math.round((date.getTime() - Date.UTC(1899, 11, date.getTime() < Date.UTC(1900, 2, 1) ? 31 : 30)) / 86400000);
const labelDate = (date: Date, period: Period) => period === 'year' ? `${date.getUTCFullYear()}` : period === 'quarter' ? `${date.getUTCFullYear()}-Q${Math.floor(date.getUTCMonth() / 3) + 1}` : `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}`;
const periodStart = (date: Date, period: Period) => new Date(Date.UTC(date.getUTCFullYear(), period === 'year' ? 0 : period === 'quarter' ? Math.floor(date.getUTCMonth() / 3) * 3 : date.getUTCMonth(), 1));
const nextPeriod = (date: Date, period: Period) => new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + (period === 'year' ? 12 : period === 'quarter' ? 3 : 1), 1));
const formulaText = (value: string) => `"=${value.replace(/~/g, '~~').replace(/\*/g, '~*').replace(/\?/g, '~?').replace(/"/g, '""')}"`;
const literalText = (value: string) => `"${value.replace(/"/g, '""')}"`;

export default function group(value: unknown) {
  let temporary: string | undefined;
  try {
    const input = value as Input;
    if (!input || typeof input.file !== 'string' || !/\.xlsx$/i.test(input.file) || typeof input.rows !== 'string' || !input.rows || typeof input.value !== 'string' || !input.value || !['sum', 'count', 'average'].includes(input.how)) throw Error('Provide a workbook, grouping fields, value field and aggregation.');
    const column = typeof input.columns === 'string' ? { field: input.columns, group: undefined } : input.columns;
    if (!column || typeof column.field !== 'string' || !column.field || (column.group !== undefined && !['month', 'quarter', 'year'].includes(column.group))) throw Error('Provide a column field and an optional month, quarter or year grouping.');
    const book = XLSX.readFile(input.file, { cellDates: false, cellFormula: true, cellStyles: true });
    if (book.Sheets['요약']) throw Error('The workbook already has a 요약 sheet.');
    const date1904 = !!book.Workbook?.WBProps?.date1904;
    const dateSerial = (date: Date) => excelDate(date) - (date1904 ? 1462 : 0);
    const sheetName = book.SheetNames[0];
    const sheet = sheetName ? book.Sheets[sheetName] : undefined;
    if (!sheet?.['!ref']) throw Error('The source sheet is empty.');
    const range = XLSX.utils.decode_range(sheet['!ref']);
    const at = (r: number, c: number) => sheet[XLSX.utils.encode_cell({ r, c })];
    const headers = Array.from({ length: range.e.c - range.s.c + 1 }, (_, i) => at(range.s.r, range.s.c + i)?.v);
    const fieldIndex = (name: string) => {
      const i = headers.indexOf(name);
      if (i < 0 || headers.lastIndexOf(name) !== i) throw Error(`Field ${name} must exist exactly once.`);
      return range.s.c + i;
    };
    const rowIndex = fieldIndex(input.rows), columnIndex = fieldIndex(column.field), valueIndex = fieldIndex(input.value);
    const groups = new Map<string, Map<string, Bucket>>();
    const columns = new Map<string, Date | undefined>();
    const excludedRows: number[] = [];
    let total = 0, count = 0, hasValueErrors = false;
    for (let r = range.s.r + 1; r <= range.e.r; r++) {
      const rawRow = at(r, rowIndex)?.v, rawColumn = at(r, columnIndex)?.v;
      if (typeof rawRow !== 'string' || !rawRow) throw Error(`Row ${r + 1} has no text row group.`);
      let key: string, start: Date | undefined;
      if (column.group) {
        const parsed = typeof rawColumn === 'number' ? XLSX.SSF.parse_date_code(rawColumn, { date1904 }) : null;
        if (!parsed || parsed.y < 1900 || (parsed.y === 1900 && parsed.m === 2 && parsed.d === 29)) throw Error(`Row ${r + 1} has no valid date.`);
        start = periodStart(new Date(Date.UTC(parsed.y, parsed.m - 1, parsed.d)), column.group);
        key = labelDate(start, column.group);
      } else {
        if (typeof rawColumn !== 'string' || !rawColumn) throw Error(`Row ${r + 1} has no text column group.`);
        key = rawColumn;
      }
      if ([...groups.keys()].some(x => x !== rawRow && x.toLowerCase() === rawRow.toLowerCase()) || [...columns.keys()].some(x => x !== key && x.toLowerCase() === key.toLowerCase())) throw Error('Group names must differ by more than case.');
      if (!groups.has(rawRow)) groups.set(rawRow, new Map());
      columns.set(key, start);
      const valueCell = at(r, valueIndex);
      if (valueCell?.t === 'e') hasValueErrors = true;
      const amount = valueCell?.v;
      if (valueCell?.t !== 'n' || typeof amount !== 'number' || !Number.isFinite(amount)) { excludedRows.push(r + 1); continue; }
      const entries = groups.get(rawRow)!;
      const bucket = entries.get(key) ?? { sum: 0, count: 0 };
      bucket.sum += amount; bucket.count++; entries.set(key, bucket); total += amount; count++;
    }
    if (!groups.size || !columns.size || !Number.isFinite(total)) throw Error('The source contains no usable rows.');
    if (column.group) {
      const dates = [...columns.values()] as Date[];
      const last = Math.max(...dates.map(d => d.getTime()));
      for (let d = new Date(Math.min(...dates.map(x => x.getTime()))); d.getTime() <= last; d = nextPeriod(d, column.group)) columns.set(labelDate(d, column.group), d);
    }
    const keys = [...columns.keys()].sort();
    const rows = [...groups.keys()];
    const output: XLSX.WorkSheet = {};
    const put = (r: number, c: number, cell: XLSX.CellObject) => { output[XLSX.utils.encode_cell({ r, c })] = cell; };
    const text = (v: string): XLSX.CellObject => ({ t: 's', v });
    put(0, 0, text(input.rows)); keys.forEach((key, i) => put(0, i + 1, text(key))); put(0, keys.length + 1, text('Total'));
    const sourceName = `'${sheetName.replace(/'/g, "''")}'`;
    const colRange = (index: number) => `${sourceName}!$${XLSX.utils.encode_col(index)}$${range.s.r + 2}:$${XLSX.utils.encode_col(index)}$${range.e.r + 1}`;
    const originalValues = colRange(valueIndex), rowRange = colRange(rowIndex), columnRange = colRange(columnIndex);
    let values = originalValues;
    if (hasValueErrors) {
      let helperName = '요약 계산';
      for (let suffix = 1; book.SheetNames.includes(helperName); suffix++) helperName = `요약 계산 ${suffix}`;
      const helper: XLSX.WorkSheet = {};
      for (let r = range.s.r + 1; r <= range.e.r; r++) {
        const source = `${sourceName}!${XLSX.utils.encode_cell({ r, c: valueIndex })}`;
        const cell = at(r, valueIndex);
        const numeric = cell?.t === 'n' && typeof cell.v === 'number' && Number.isFinite(cell.v) ? cell.v : 0;
        helper[XLSX.utils.encode_cell({ r, c: 0 })] = numberCell(numeric, `IFERROR(IF(ISNUMBER(${source}),${source},0),0)`);
      }
      helper['!ref'] = XLSX.utils.encode_range({ s: { r: range.s.r + 1, c: 0 }, e: { r: range.e.r, c: 0 } });
      XLSX.utils.book_append_sheet(book, helper, helperName);
      book.Workbook ??= {};
      book.Workbook.Sheets ??= [];
      const index = book.SheetNames.indexOf(helperName);
      book.Workbook.Sheets[index] = { name: helperName, Hidden: 1 };
      values = `'${helperName.replace(/'/g, "''")}'!$A$${range.s.r + 2}:$A$${range.e.r + 1}`;
    }
    const aggregate = (sum: number, n: number) => input.how === 'sum' ? sum : input.how === 'count' ? n : n ? sum / n : 0;
    const formula = (row: string, key: string) => {
      const condition = column.group ? `${columnRange},">="&${dateSerial(columns.get(key)!)},${columnRange},"<"&${dateSerial(nextPeriod(columns.get(key)!, column.group))}` : `${columnRange},${formulaText(key)}`;
      const sum = `SUMIFS(${values},${rowRange},${formulaText(row)},${condition})`;
      if (input.how === 'sum') return sum;
      const numeric = `SUMPRODUCT(--ISNUMBER(${originalValues}),--(${rowRange}=${literalText(row)}),${column.group ? `--(${columnRange}>=${dateSerial(columns.get(key)!)}),--(${columnRange}<${dateSerial(nextPeriod(columns.get(key)!, column.group))})` : `--(${columnRange}=${literalText(key)})`})`;
      return input.how === 'count' ? numeric : `IFERROR(${sum}/${numeric},0)`;
    };
    rows.forEach((row, i) => {
      put(i + 1, 0, text(row));
      let rowSum = 0, rowCount = 0;
      keys.forEach((key, j) => { const bucket = groups.get(row)!.get(key) ?? { sum: 0, count: 0 }; rowSum += bucket.sum; rowCount += bucket.count; put(i + 1, j + 1, numberCell(aggregate(bucket.sum, bucket.count), formula(row, key))); });
      const first = XLSX.utils.encode_cell({ r: i + 1, c: 1 }), last = XLSX.utils.encode_cell({ r: i + 1, c: keys.length });
      const totalFormula = input.how === 'average' ? `IFERROR(SUMIFS(${values},${rowRange},${formulaText(row)})/SUMPRODUCT(--ISNUMBER(${originalValues}),--(${rowRange}=${literalText(row)})),0)` : `SUM(${first}:${last})`;
      put(i + 1, keys.length + 1, numberCell(aggregate(rowSum, rowCount), totalFormula));
    });
    put(rows.length + 1, 0, text('Total'));
    keys.forEach((key, j) => {
      let sum = 0, n = 0;
      for (const row of rows) { const b = groups.get(row)!.get(key); if (b) { sum += b.sum; n += b.count; } }
      const first = XLSX.utils.encode_cell({ r: 1, c: j + 1 }), last = XLSX.utils.encode_cell({ r: rows.length, c: j + 1 });
      const columnCondition = column.group ? `${columnRange},">="&${dateSerial(columns.get(key)!)},${columnRange},"<"&${dateSerial(nextPeriod(columns.get(key)!, column.group))}` : `${columnRange},${formulaText(key)}`;
      const columnMatch = column.group ? `--(${columnRange}>=${dateSerial(columns.get(key)!)}),--(${columnRange}<${dateSerial(nextPeriod(columns.get(key)!, column.group))})` : `--(${columnRange}=${literalText(key)})`;
      const f = input.how === 'average' ? `IFERROR(SUMIFS(${values},${columnCondition})/SUMPRODUCT(--ISNUMBER(${originalValues}),${columnMatch}),0)` : `SUM(${first}:${last})`;
      put(rows.length + 1, j + 1, numberCell(aggregate(sum, n), f));
    });
    const firstTotal = XLSX.utils.encode_cell({ r: 1, c: keys.length + 1 }), lastTotal = XLSX.utils.encode_cell({ r: rows.length, c: keys.length + 1 });
    const grandFormula = input.how === 'average' ? `IFERROR(SUM(${values})/COUNT(${originalValues}),0)` : `SUM(${firstTotal}:${lastTotal})`;
    put(rows.length + 1, keys.length + 1, numberCell(aggregate(total, count), grandFormula));
    output['!ref'] = XLSX.utils.encode_range({ s: { r: 0, c: 0 }, e: { r: rows.length + 1, c: keys.length + 1 } });
    XLSX.utils.book_append_sheet(book, output, '요약');
    const id = randomUUID();
    const destination = join(dirname(input.file), `${basename(input.file, '.xlsx')}.summary-${id}.xlsx`);
    temporary = `${destination}.tmp`;
    const fd = openSync(temporary, 'wx');
    try { writeFileSync(fd, XLSX.write(book, { type: 'buffer', bookType: 'xlsx' })); } finally { closeSync(fd); }
    const check = XLSX.readFile(temporary).Sheets['요약'];
    const grand = check?.[XLSX.utils.encode_cell({ r: rows.length + 1, c: keys.length + 1 })];
    let verifiedSum = 0, verifiedCount = 0;
    for (let i = 0; i < rows.length; i++) for (let j = 0; j < keys.length; j++) {
      const cell = check?.[XLSX.utils.encode_cell({ r: i + 1, c: j + 1 })];
      const bucket = groups.get(rows[i]!)!.get(keys[j]!) ?? { sum: 0, count: 0 };
      if (!cell?.f || cell.v !== aggregate(bucket.sum, bucket.count)) throw Error('A summary cell did not reconcile with its source rows.');
      verifiedSum += bucket.sum; verifiedCount += bucket.count;
    }
    const tolerance = Number.EPSILON * Math.max(1, Math.abs(total), Math.abs(verifiedSum)) * Math.max(1, count);
    if (!grand?.f || grand.v !== aggregate(total, count) || verifiedCount !== count || Math.abs(verifiedSum - total) > tolerance) throw Error('The output total did not reconcile with the source.');
    renameSync(temporary, destination); temporary = undefined;
    return { ok: true as const, result: { file: destination, excludedRows, sourceSum: total, message: 'Created a table with formulas.' } };
  } catch (error) {
    if (temporary) { try { rmSync(temporary, { force: true }); } catch {} }
    return { ok: false as const, error: { code: 'EXCEL_GROUP_FAILED', message: error instanceof Error ? error.message : String(error) } };
  }
}
if (import.meta.main) {
  try { console.log(JSON.stringify(group(JSON.parse(await Bun.stdin.text())))); }
  catch (error) { console.log(JSON.stringify({ ok: false, error: { code: 'EXCEL_GROUP_FAILED', message: error instanceof Error ? error.message : String(error) } })); }
}
