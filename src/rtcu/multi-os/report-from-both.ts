import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import * as XLSX from 'xlsx';

export type ReportOs = 'windows' | 'mac';
export type NumberFormat = 'plain' | 'en-US' | 'de-DE' | 'accounting';
export type CellValue = string | number | null;

export interface CheckedRow {
  readonly values: Readonly<Record<string, CellValue>>;
  readonly source?: Readonly<Record<string, string>>;
}

export interface CheckedTable {
  readonly os: ReportOs;
  readonly file: string;
  readonly columns: readonly string[];
  readonly rows: readonly CheckedRow[];
  readonly numberFormat?: NumberFormat;
}

export interface ReportFromBothInput {
  readonly windows?: CheckedTable;
  readonly mac?: CheckedTable;
  readonly keyColumn?: string;
  readonly valueColumn?: string;
  readonly output?: { readonly markdownPath: string; readonly xlsxPath: string };
}

export interface ReportFigure {
  readonly original: string;
  readonly value: number;
  readonly source: string;
  readonly sourceHref: string;
  readonly row: number;
}

export interface ReportRow {
  readonly key: string;
  readonly status: 'paired' | 'windows-only' | 'mac-only';
  readonly windows?: ReportFigure;
  readonly mac?: ReportFigure;
  readonly difference: number | null;
}

export interface CrossOsReportEvent extends ReportFromBothInput {
  readonly type: 'cross-os-report-from-both';
}

export function runCrossOsReportEvent(event: CrossOsReportEvent): ReportFromBothResult {
  if (event.type !== 'cross-os-report-from-both') throw new Error(`Unsupported cross-OS event: ${String(event.type)}`);
  return reportFromBoth(event);
}

export interface ReportFromBothResult {
  readonly status: 'complete' | 'partial' | 'blocked';
  readonly reason?: string;
  readonly keyColumn: string | null;
  readonly keyColumnProposed: boolean;
  readonly valueColumn: string | null;
  readonly rows: readonly ReportRow[];
  readonly sums: { readonly windows: number; readonly mac: number; readonly difference: number; readonly windowsRows: number; readonly macRows: number };
  readonly independentSums: { readonly windows: number; readonly mac: number; readonly difference: number };
  readonly markdown: string;
  readonly markdownPath: string | null;
  readonly xlsxPath: string | null;
  readonly xlsxBytes: Uint8Array | null;
  readonly missing: readonly ReportOs[];
  readonly card: string;
}

const emptyResult = (missing: ReportOs[], reason: string): ReportFromBothResult => ({
  status: 'blocked', reason, keyColumn: null, keyColumnProposed: false, valueColumn: null, rows: [],
  sums: { windows: 0, mac: 0, difference: 0, windowsRows: 0, macRows: 0 },
  independentSums: { windows: 0, mac: 0, difference: 0 }, markdown: `# Report from Windows and Mac\n\n${reason}\n`,
  markdownPath: null, xlsxPath: null, xlsxBytes: null, missing, card: reason,
});

function numeric(value: CellValue, format: NumberFormat): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (value === null || !value.trim()) return null;
  let text = value.trim().replace(/[￥$€£\s]/gu, '');
  const negative = /^\(.*\)$/.test(text);
  if (negative) text = text.slice(1, -1);
  if (format === 'de-DE') text = text.includes(',') ? text.replaceAll('.', '').replace(',', '.') : text;
  else text = text.replaceAll(',', '');
  const parsed = Number(text);
  return Number.isFinite(parsed) ? (negative ? -parsed : parsed) : null;
}

function keyOf(value: CellValue): string {
  return value === null ? '' : String(value).trim().toLocaleLowerCase();
}

function hrefFor(file: string, source: string): string {
  if (/^[a-z][a-z\d+.-]*:/iu.test(source)) return source;
  const location = source ? `${file}#${source}` : file;
  if (/^[a-z]:[\\/]/iu.test(location)) return `file:///${encodeURI(location.replaceAll('\\', '/'))}`;
  return `file://${encodeURI(location)}`;
}

function figure(table: CheckedTable, row: CheckedRow, rowIndex: number, valueColumn: string, value: number): ReportFigure {
  const original = row.values[valueColumn];
  const display = original === null || original === undefined ? '' : String(original);
  const source = row.source?.[valueColumn] ?? row.source?.[''] ?? 'not looked at';
  return { original: display, value, source, sourceHref: hrefFor(table.file, source === 'not looked at' ? '' : source), row: rowIndex + 2 };
}

function chooseColumn(windows: CheckedTable, mac: CheckedTable, requested?: string): { column: string | null; proposed: boolean } {
  if (requested) return { column: windows.columns.includes(requested) && mac.columns.includes(requested) ? requested : null, proposed: false };
  const preferred = ['id', 'name', 'item', 'account', 'code'];
  const common = windows.columns.filter(column => mac.columns.includes(column));
  const preferredCommon = common.find(column => preferred.includes(column.toLocaleLowerCase()));
  if (preferredCommon) return { column: preferredCommon, proposed: true };
  const unique = common.find(column => {
    const left = windows.rows.map(row => keyOf(row.values[column])).filter(Boolean);
    const right = mac.rows.map(row => keyOf(row.values[column])).filter(Boolean);
    return left.length === windows.rows.length && right.length === mac.rows.length && new Set(left).size === left.length && new Set(right).size === right.length;
  });
  return { column: unique ?? null, proposed: unique !== null };
}

function chooseValueColumn(windows: CheckedTable, mac: CheckedTable, keyColumn: string, requested?: string): string | null {
  if (requested) return windows.columns.includes(requested) && mac.columns.includes(requested) ? requested : null;
  return windows.columns.find(column => column !== keyColumn && mac.columns.includes(column) && windows.rows.every(row => numeric(row.values[column], windows.numberFormat ?? 'plain') !== null) && mac.rows.every(row => numeric(row.values[column], mac.numberFormat ?? 'plain') !== null)) ?? null;
}

function csvCell(value: string): string { return `"${value.replaceAll('"', '""')}"`; }

export function reportFromBoth(input: ReportFromBothInput): ReportFromBothResult {
  const missing: ReportOs[] = [];
  if (!input.windows) missing.push('windows');
  if (!input.mac) missing.push('mac');
  if (missing.length) return emptyResult(missing, `Expected checked ${missing.join(' and ')} table${missing.length > 1 ? 's' : ''}; observed no file. The missing side was not looked at.`);
  const windows = input.windows!, mac = input.mac!;
  const selectedKey = chooseColumn(windows, mac, input.keyColumn);
  if (!selectedKey.column) return emptyResult([], input.keyColumn ? `Expected key column ${input.keyColumn} in both checked tables; observed it was absent.` : 'Expected a shared unique key column; observed none. No rows were joined.');
  const valueColumn = chooseValueColumn(windows, mac, selectedKey.column, input.valueColumn);
  if (!valueColumn) return emptyResult([], input.valueColumn ? `Expected value column ${input.valueColumn} in both checked tables; observed it was absent.` : 'Expected one shared numeric value column; observed none.');
  const left = new Map<string, { row: CheckedRow; index: number }>(), right = new Map<string, { row: CheckedRow; index: number }>();
  for (const [index, row] of windows.rows.entries()) {
    const key = keyOf(row.values[selectedKey.column]);
    if (!key || left.has(key)) return emptyResult([], `Expected unique Windows keys in ${selectedKey.column}; observed a blank or duplicate at row ${index + 2}.`);
    left.set(key, { row, index });
  }
  for (const [index, row] of mac.rows.entries()) {
    const key = keyOf(row.values[selectedKey.column]);
    if (!key || right.has(key)) return emptyResult([], `Expected unique Mac keys in ${selectedKey.column}; observed a blank or duplicate at row ${index + 2}.`);
    right.set(key, { row, index });
  }
  const ordered = [...left.keys(), ...[...right.keys()].filter(key => !left.has(key))];
  const rows: ReportRow[] = [];
  let windowsSum = 0, macSum = 0;
  for (const key of ordered) {
    const l = left.get(key), r = right.get(key);
    const lv = l && numeric(l.row.values[valueColumn], windows.numberFormat ?? 'plain');
    const rv = r && numeric(r.row.values[valueColumn], mac.numberFormat ?? 'plain');
    if (l && lv === null) return emptyResult([], `Expected a measured Windows number at row ${l.index + 2}; observed ${String(l.row.values[valueColumn])}.`);
    if (r && rv === null) return emptyResult([], `Expected a measured Mac number at row ${r.index + 2}; observed ${String(r.row.values[valueColumn])}.`);
    if (lv !== null && lv !== undefined) windowsSum += lv;
    if (rv !== null && rv !== undefined) macSum += rv;
    rows.push({ key: l?.row.values[selectedKey.column] === undefined ? String(r!.row.values[selectedKey.column]) : String(l.row.values[selectedKey.column]), status: l && r ? 'paired' : l ? 'windows-only' : 'mac-only', ...(l && lv != null ? { windows: figure(windows, l.row, l.index, valueColumn, lv) } : {}), ...(r && rv != null ? { mac: figure(mac, r.row, r.index, valueColumn, rv) } : {}), difference: l && r ? lv! - rv! : null });
  }
  const independentWindows = windows.rows.reduce((sum, row) => sum + numeric(row.values[valueColumn], windows.numberFormat ?? 'plain')!, 0);
  const independentMac = mac.rows.reduce((sum, row) => sum + numeric(row.values[valueColumn], mac.numberFormat ?? 'plain')!, 0);
  const independentDifference = independentWindows - independentMac;
  const markdown = markdownReport(windows, mac, selectedKey.column, selectedKey.proposed, valueColumn, rows, windowsSum, macSum);
  const xlsxBytes = workbookBytes(selectedKey.column, valueColumn, rows, windowsSum, macSum);
  let markdownPath: string | null = null, xlsxPath: string | null = null;
  if (input.output) {
    markdownPath = input.output.markdownPath; xlsxPath = input.output.xlsxPath;
    mkdirSync(dirname(markdownPath), { recursive: true }); mkdirSync(dirname(xlsxPath), { recursive: true });
    writeFileSync(markdownPath, markdown); writeFileSync(xlsxPath, xlsxBytes);
  }
  return { status: 'complete', keyColumn: selectedKey.column, keyColumnProposed: selectedKey.proposed, valueColumn, rows, sums: { windows: windowsSum, mac: macSum, difference: windowsSum - macSum, windowsRows: windows.rows.length, macRows: mac.rows.length }, independentSums: { windows: independentWindows, mac: independentMac, difference: independentDifference }, markdown, markdownPath, xlsxPath, xlsxBytes, missing: [], card: `${selectedKey.proposed ? 'Proposed' : 'Named'} key column: ${selectedKey.column}; ${windows.rows.length} Windows rows, ${mac.rows.length} Mac rows; ${rows.filter(row => row.status === 'paired').length} pairs.` };
}

function markdownReport(windows: CheckedTable, mac: CheckedTable, key: string, proposed: boolean, value: string, rows: readonly ReportRow[], windowsSum: number, macSum: number): string {
  const lines = [`# Report from Windows and Mac`, '', `${proposed ? 'Proposed' : 'Named'} match column: **${key}**`, `Value column: **${value}**`, `Sources: Windows **${windows.file}**; Mac **${mac.file}**`, '', `| ${key} | Windows | Mac | Difference (Windows − Mac) |`, '| --- | ---: | ---: | ---: |'];
  for (const row of rows) lines.push(`| ${row.key} | ${row.windows ? `[${row.windows.original}](${row.windows.sourceHref})` : '—'} | ${row.mac ? `[${row.mac.original}](${row.mac.sourceHref})` : '—'} | ${row.difference === null ? '—' : row.difference} |`);
  lines.push('', `Windows sum (${windows.rows.length} rows): **${windowsSum}**`, `Mac sum (${mac.rows.length} rows): **${macSum}**`, `Difference: **${windowsSum - macSum}**`, '', 'Figures are copied from checked source cells; surrounding words are explanatory.');
  return `${lines.join('\n')}\n`;
}

function workbookBytes(key: string, value: string, rows: readonly ReportRow[], windowsSum: number, macSum: number): Uint8Array {
  const data: (string | number)[][] = [[key, 'Windows', 'Mac', 'Difference (Windows − Mac)', 'Windows source', 'Mac source']];
  for (const row of rows) data.push([row.key, row.windows?.original ?? '—', row.mac?.original ?? '—', row.difference ?? '—', row.windows?.source ?? 'not looked at', row.mac?.source ?? 'not looked at']);
  data.push([`Windows sum (${rows.filter(row => row.windows).length} rows)`, windowsSum, '', '', '', '']);
  data.push([`Mac sum (${rows.filter(row => row.mac).length} rows)`, '', macSum, '', '', '']);
  const sheet = XLSX.utils.aoa_to_sheet(data);
  rows.forEach((row, index) => {
    const excelRow = index + 2;
    if (row.windows) sheet[`B${excelRow}`]!.l = { Target: row.windows.sourceHref, Tooltip: row.windows.source };
    if (row.mac) sheet[`C${excelRow}`]!.l = { Target: row.mac.sourceHref, Tooltip: row.mac.source };
  });
  const book = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(book, sheet, 'Report');
  return XLSX.write(book, { type: 'buffer', bookType: 'xlsx' }) as Uint8Array;
}

export const buildReportFromBoth = reportFromBoth;
export const createReportFromBoth = reportFromBoth;
