import { openSync, closeSync, writeFileSync, unlinkSync } from 'node:fs';
import { dirname, extname, basename, join } from 'node:path';
import * as XLSX from 'xlsx';

type Column = { title: string; type: 'text' | 'number' | 'money' | 'date' };
type Sheet = { name: string; columns: Column[]; rows: unknown[][]; total?: string[] };
type Input = { file: string; sheets: Sheet[] };

export default function makeExcel(value: unknown) {
  let reserved: string | undefined;
  try {
    const input = value as Input;
    if (!input || typeof input.file !== 'string' || !input.file || extname(input.file).toLowerCase() !== '.xlsx' || !Array.isArray(input.sheets) || !input.sheets.length) throw Error('Expected an .xlsx file and at least one sheet');
    const book = XLSX.utils.book_new();
    const names: { requested: string; actual: string }[] = [];
    for (const sheet of input.sheets) {
      if (!sheet || typeof sheet.name !== 'string' || !Array.isArray(sheet.columns) || !sheet.columns.length || !Array.isArray(sheet.rows)) throw Error('Invalid sheet');
      let base = sheet.name.replace(/[\\/?*\[\]:]/g, '_').replace(/^'+|'+$/g, '').slice(0, 31) || 'Sheet';
      let name = base, n = 1;
      while (names.some(x => x.actual.toLowerCase() === name.toLowerCase())) { const suffix = ` (${n++})`; name = base.slice(0, 31 - suffix.length) + suffix; }
      names.push({ requested: sheet.name, actual: name });
      for (const c of sheet.columns) if (!c || typeof c.title !== 'string' || !['text', 'number', 'money', 'date'].includes(c.type)) throw Error('Invalid column');
      if (sheet.total && (!Array.isArray(sheet.total) || sheet.total.some(t => !sheet.columns.some(c => c.title === t && (c.type === 'number' || c.type === 'money'))))) throw Error('Invalid total column');
      const ws: XLSX.WorkSheet = {};
      const widths = sheet.columns.map(c => [...c.title].reduce((s, ch) => s + (ch.charCodeAt(0) > 255 ? 2 : 1), 0));
      const put = (r: number, c: number, cell: XLSX.CellObject) => { ws[XLSX.utils.encode_cell({ r, c })] = cell; };
      sheet.columns.forEach((c, i) => put(0, i, { t: 's', v: c.title }));
      sheet.rows.forEach((row, r) => {
        if (!Array.isArray(row) || row.length !== sheet.columns.length) throw Error('Row does not match columns');
        row.forEach((v, c) => {
          const type = sheet.columns[c]!.type;
          if (v === null || v === undefined) return;
          let cell: XLSX.CellObject;
          if (type === 'text') { if (typeof v !== 'string') throw Error('Expected text'); cell = { t: 's', v }; }
          else if (type === 'date') { if (typeof v !== 'string' || !/^\d{4}-\d\d-\d\d$/.test(v) || !Number.isFinite(Date.parse(v)) || new Date(v).toISOString().slice(0, 10) !== v) throw Error('Expected ISO date'); cell = { t: 'd', v: new Date(v), z: 'yyyy-mm-dd' }; }
          else { if (typeof v !== 'number' || !Number.isFinite(v)) throw Error('Expected number'); cell = { t: 'n', v, ...(type === 'money' ? { z: '#,##0.00' } : {}) }; }
          widths[c] = Math.max(widths[c]!, [...String(v)].reduce((s, ch) => s + (ch.charCodeAt(0) > 255 ? 2 : 1), 0));
          put(r + 1, c, cell);
        });
      });
      if (sheet.total?.length) sheet.columns.forEach((c, i) => {
        if (!sheet.total!.includes(c.title)) return;
        const col = XLSX.utils.encode_col(i), end = sheet.rows.length + 1;
        const sum = sheet.rows.reduce((s, row) => s + (typeof row[i] === 'number' ? row[i] as number : 0), 0);
        put(end, i, { t: 'n', v: sum, f: sheet.rows.length ? `SUM(${col}2:${col}${end})` : 'SUM(0)' });
      });
      ws['!ref'] = XLSX.utils.encode_range({ s: { r: 0, c: 0 }, e: { r: sheet.rows.length + (sheet.total?.length ? 1 : 0), c: sheet.columns.length - 1 } });
      ws['!cols'] = widths.map(wch => ({ wch: wch + 2 }));
      if ((sheet as Sheet & { filterHeader?: boolean }).filterHeader) ws['!autofilter'] = { ref: ws['!ref'] };
      XLSX.utils.book_append_sheet(book, ws, name);
    }
    const data = XLSX.write(book, { type: 'buffer', bookType: 'xlsx', cellDates: true });
    const ext = extname(input.file), stem = basename(input.file, ext);
    for (let i = 0; ; i++) {
      const candidate = join(dirname(input.file), `${stem}${i ? ` (${i})` : ''}${ext}`);
      try { const fd = openSync(candidate, 'wx'); reserved = candidate; try { writeFileSync(fd, data); } finally { closeSync(fd); } break; }
      catch (error) { if ((error as NodeJS.ErrnoException).code === 'EEXIST') continue; throw error; }
    }
    return { ok: true, result: { file: reserved, sheets: names } };
  } catch (error) {
    if (reserved) { try { unlinkSync(reserved); } catch {} }
    return { ok: false, error: { code: 'EXCEL_MAKE_FAILED', message: error instanceof Error ? error.message : String(error) } };
  }
}
if (import.meta.main) {
  try { console.log(JSON.stringify(makeExcel(JSON.parse(await Bun.stdin.text())))); }
  catch (error) { console.log(JSON.stringify({ ok: false, error: { code: 'INVALID_JSON', message: String(error) } })); }
}
