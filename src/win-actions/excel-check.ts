import { extname } from 'node:path';
import * as XLSX from 'xlsx';
import policy from '../../graphs/policies/excel-check.yaml';

type Check = 'error_values' | 'incomplete_sum' | 'numeric_text' | 'constant_formula' | 'duplicate_rows' | 'text_date' | 'future_date' | 'hidden_content';
type Finding = { check: Check; severity: string; sheet: string; cell: string; contents: string; why: string };
const checks: Check[] = ['error_values', 'incomplete_sum', 'numeric_text', 'constant_formula', 'duplicate_rows', 'text_date', 'future_date', 'hidden_content'];
type Item = { address: string; r: number; c: number; cell: XLSX.CellObject };
const content = (cell: XLSX.CellObject) => cell.f ? `=${cell.f}` : String(cell.w ?? cell.v ?? '');
const hasValue = (cell: XLSX.CellObject) => cell.f != null || (cell.v !== null && cell.v !== undefined && cell.v !== '');
const textDate = (v: unknown) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && Number.isFinite(Date.parse(v));

/** Inspect without opening Excel or writing the workbook. Cached error values are not recalculated. */
export default function checkExcel(input: unknown) {
  if (!input || typeof input !== 'object' || Array.isArray(input)
    || Object.keys(input).some(k => k !== 'file') || typeof (input as { file?: unknown }).file !== 'string'
    || extname((input as { file: string }).file).toLowerCase() !== '.xlsx') {
    return { ok: false, error: { code: 'invalid-input', message: 'Provide an .xlsx workbook file only.' } };
  }
  try {
    if (checks.some(k => !Number.isSafeInteger(policy[k]) || policy[k] < 0) || !Number.isSafeInteger(policy.future_years) || policy.future_years < 0) throw Error('Invalid check policy');
    const book = XLSX.readFile((input as { file: string }).file, { cellFormula: true, cellStyles: true, cellDates: true });
    const findings: Finding[] = [];
    const counts = Object.fromEntries(checks.map(k => [k, 0])) as Record<Check, number>;
    const add = (check: Check, sheet: string, item: Item, reason: string) => {
      counts[check]++;
      if (counts[check] <= policy[check]) findings.push({ check, severity: check === 'error_values' || check === 'incomplete_sum' ? 'high' : 'medium', sheet, cell: item.address, contents: content(item.cell), why: `This looks like ${reason}.` });
    };
    for (const [index, sheet] of book.SheetNames.entries()) {
      const ws = book.Sheets[sheet]!;
      const items: Item[] = Object.keys(ws).filter(a => !a.startsWith('!')).map(address => ({ address, ...XLSX.utils.decode_cell(address), cell: ws[address] as XLSX.CellObject })).filter(x => hasValue(x.cell)).sort((a, b) => a.r - b.r || a.c - b.c);
      const columns = new Map<number, Item[]>(), rows = new Map<number, Item[]>();
      for (const item of items) {
        (columns.get(item.c) ?? (columns.set(item.c, []), columns.get(item.c)!)).push(item);
        (rows.get(item.r) ?? (rows.set(item.r, []), rows.get(item.r)!)).push(item);
      }
      const seenRows = new Map<string, Item>();
      for (const row of rows.values()) {
        // Single-cell repetitions are often labels, not duplicate records.
        if (row.length < 2) continue;
        const signature = JSON.stringify(row.map(x => [x.c, x.cell.t, x.cell.v, x.cell.f]));
        const previous = seenRows.get(signature);
        if (previous) add('duplicate_rows', sheet, row[0]!, `a duplicate of the row at ${previous.address}`);
        else seenRows.set(signature, row[0]!);
      }
      for (const col of columns.values()) {
        const numericCount = col.filter(x => x.cell.t === 'n' && !x.cell.f).length;
        for (let i = 0; i < col.length; i++) {
          const item = col[i]!, cell = item.cell;
          if (cell.t === 'e') add('error_values', sheet, item, 'a spreadsheet calculation error');
          if (!cell.f && cell.t === 's' && typeof cell.v === 'string' && /^[-+]?\d+(?:\.\d+)?$/.test(cell.v.trim()) && numericCount >= 2) add('numeric_text', sheet, item, 'a number stored as text in a numeric column');
          if (!cell.f && col[i - 1]?.r === item.r - 1 && col[i + 1]?.r === item.r + 1 && col[i - 1]?.cell.f && col[i + 1]?.cell.f) add('constant_formula', sheet, item, 'a constant between formulas');
          if (!cell.f && textDate(cell.v)) add('text_date', sheet, item, 'a date stored as text');
          if (cell.t === 'd' && cell.v instanceof Date && cell.v.getUTCFullYear() > new Date().getUTCFullYear() + policy.future_years) add('future_date', sheet, item, 'a date unusually far in the future');
          if ((book.Workbook?.Sheets?.[index]?.Hidden ?? 0) !== 0 || ws['!rows']?.[item.r]?.hidden || ws['!cols']?.[item.c]?.hidden) add('hidden_content', sheet, item, 'content hidden in a sheet, row or column');
          // Only the last filled cell can be a total: intermediate SUMs may be subtotals.
          const match = cell.f?.match(/^\s*SUM\(\s*\$?([A-Z]+)\$?(\d+)\s*:\s*\$?([A-Z]+)\$?(\d+)\s*\)\s*$/i);
          if (match && i === col.length - 1 && XLSX.utils.decode_col(match[1]!.toUpperCase()) === item.c && match[1]!.toUpperCase() === match[3]!.toUpperCase()) {
            let start = i - 1;
            while (start > 0 && col[start - 1]!.r === col[start]!.r - 1 && col[start - 1]!.cell.t === 'n' && !col[start - 1]!.cell.f) start--;
            const block = col.slice(start, i);
            if (block.length && block.every(x => x.cell.t === 'n' && !x.cell.f) && (+match[2]! > block[0]!.r + 1 || +match[4]! < block[block.length - 1]!.r + 1)) add('incomplete_sum', sheet, item, 'a SUM that omits rows in the adjacent filled block');
          }
        }
      }
    }
    findings.sort((a, b) => checks.indexOf(a.check) - checks.indexOf(b.check));
    return { ok: true, result: { findings, total: checks.reduce((n, k) => n + counts[k], 0), counts, checksRun: checks } };
  } catch {
    return { ok: false, error: { code: 'read-failed', message: 'The workbook could not be read or the check policy is invalid.' } };
  }
}

if (import.meta.main) {
  try { console.log(JSON.stringify(checkExcel(JSON.parse(await Bun.stdin.text())))); }
  catch { console.log(JSON.stringify({ ok: false, error: { code: 'invalid-json', message: 'Provide one JSON object.' } })); }
}
