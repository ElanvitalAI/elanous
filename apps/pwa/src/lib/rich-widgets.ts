// DESKTOP-CHAT-RICH-WIDGETS (대표 12-04 12:43 «people want to see screenshots in the chat, not go to the browser; the answer
// itself must carry image widgets, and sheet widgets too») — the pure half of the chat's rich widgets: reading a CSV/TSV
// table out of an answer or a tool result, column types, the totals row (and whether it adds up), sort, copy/download text,
// and the image viewer's «open in the built-in browser» address. One renderer for every chat surface (web · desktop), no
// second stack (neighbour DESKTOP-INLINE-REVIEW-CARDS reuses it).

/** Defaults in code (no option, no flag): how much of a sheet the chat shows before «Show all». */
export const SHEET_PREVIEW_ROWS = 50;
/** A sheet bigger than this is cut (the download still has every row read). */
export const SHEET_MAX_ROWS = 5000;
export const SHEET_MAX_COLUMNS = 60;

export type ColumnType = 'number' | 'date' | 'text';
export interface SheetColumn { name: string; type: ColumnType }
export interface Sheet {
  name: string;
  columns: SheetColumn[];
  rows: string[][];
  /** The table's own last row that says Total/Sum/합계 — kept apart so sorting never moves it. */
  totals?: string[];
  /** Per column: the totals row's value disagrees with the sum of the rows (number columns only). */
  totalsMismatch: boolean[];
  /** Per column: the sum of the rows (number columns) — shown as «Sum» when the table has no totals row. */
  sums: Array<number | null>;
  truncated: boolean;
}

export type SheetSource = 'csv' | 'tsv';

/** RFC 4180-style reader: quoted cells, doubled quotes, newlines inside quotes, CRLF. */
export function parseDelimited(text: string, sep: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') { cell += '"'; i++; } else quoted = false;
      } else cell += ch;
      continue;
    }
    if (ch === '"' && cell === '') { quoted = true; continue; }
    if (ch === sep) { row.push(cell); cell = ''; continue; }
    if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(cell); cell = '';
      if (row.some((c) => c.trim() !== '')) rows.push(row);
      row = [];
      continue;
    }
    cell += ch;
  }
  row.push(cell);
  if (row.some((c) => c.trim() !== '')) rows.push(row);
  return rows;
}

const NUMBER_RE = /^[-+(]?\s*[$€£¥₩]?\s*\d[\d,]*(\.\d+)?\s*%?\)?$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}([ T]\d{2}:\d{2}(:\d{2})?)?/;
const TOTALS_RE = /^(grand\s+)?(total|totals|sum|합계|총계|소계)$/i;

/** «1,234.5» «$12» «(30)» «12%» → number; anything else → null. */
export function cellNumber(cell: string): number | null {
  const t = cell.trim();
  if (!t || !NUMBER_RE.test(t)) return null;
  const negative = t.startsWith('-') || (t.startsWith('(') && t.endsWith(')'));
  const n = Number(t.replace(/[^\d.]/g, ''));
  if (!Number.isFinite(n)) return null;
  return negative ? -n : n;
}

function columnType(values: string[]): ColumnType {
  const filled = values.map((v) => v.trim()).filter((v) => v !== '');
  if (filled.length === 0) return 'text';
  if (filled.every((v) => cellNumber(v) !== null)) return 'number';
  if (filled.every((v) => DATE_RE.test(v))) return 'date';
  return 'text';
}

/** Round to the precision the cells use, so 0.1 + 0.2 reads 0.3. */
function tidy(n: number): number { return Math.round(n * 1e6) / 1e6; }

export function sheetFromText(text: string, source: SheetSource, name = source === 'tsv' ? 'table.tsv' : 'table.csv'): Sheet | null {
  const all = parseDelimited(text.replace(/^﻿/, ''), source === 'tsv' ? '\t' : ',');
  if (all.length < 2) return null;
  const width = Math.min(SHEET_MAX_COLUMNS, Math.max(...all.map((r) => r.length)));
  if (width < 2) return null;
  const pad = (r: string[]) => Array.from({ length: width }, (_, i) => (r[i] ?? '').trim());
  const header = pad(all[0]!);
  let body = all.slice(1).map(pad);
  const truncated = body.length > SHEET_MAX_ROWS;
  if (truncated) body = body.slice(0, SHEET_MAX_ROWS);
  let totals: string[] | undefined;
  const last = body[body.length - 1];
  if (last && body.length > 1 && last.some((c) => TOTALS_RE.test(c))) { totals = last; body = body.slice(0, -1); }
  const columns = header.map((h, i) => ({ name: h || `Column ${i + 1}`, type: columnType(body.map((r) => r[i]!)) }));
  const sums = columns.map((c, i) => c.type === 'number'
    ? tidy(body.reduce((acc, r) => acc + (cellNumber(r[i]!) ?? 0), 0))
    : null);
  const totalsMismatch = columns.map((c, i) => {
    if (!totals || c.type !== 'number') return false;
    const said = cellNumber(totals[i]!);
    return said !== null && Math.abs(said - sums[i]!) > 1e-6 * Math.max(1, Math.abs(said));
  });
  return { name, columns, rows: body, ...(totals ? { totals } : {}), totalsMismatch, sums, truncated };
}

/** Sort by one column (numbers as numbers, the rest by text); the totals row never moves. */
export function sortRows(sheet: Sheet, column: number, direction: 'asc' | 'desc'): string[][] {
  const type = sheet.columns[column]?.type ?? 'text';
  const sign = direction === 'asc' ? 1 : -1;
  return [...sheet.rows].sort((a, b) => {
    if (type === 'number') {
      const x = cellNumber(a[column]!); const y = cellNumber(b[column]!);
      if (x === null && y === null) return 0;
      if (x === null) return 1;
      if (y === null) return -1;
      return (x - y) * sign;
    }
    return a[column]!.localeCompare(b[column]!, undefined, { numeric: true }) * sign;
  });
}

/** The whole table as TSV — what «Copy» puts on the clipboard (pastes into Excel/Sheets as cells). */
export function sheetToTsv(sheet: Sheet, rows: string[][] = sheet.rows): string {
  const line = (r: string[]) => r.map((c) => c.replace(/[\t\n\r]+/g, ' ')).join('\t');
  return [sheet.columns.map((c) => c.name), ...rows, ...(sheet.totals ? [sheet.totals] : [])].map(line).join('\n');
}

/** The whole table as CSV — what «Download» saves (Excel opens it). Formula-looking cells stay text (no CSV injection). */
export function sheetToCsv(sheet: Sheet, rows: string[][] = sheet.rows): string {
  const cell = (c: string) => {
    const safe = /^[=+\-@]/.test(c) && cellNumber(c) === null ? `'${c}` : c;
    return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
  };
  return '﻿' + [sheet.columns.map((c) => c.name), ...rows, ...(sheet.totals ? [sheet.totals] : [])]
    .map((r) => r.map(cell).join(',')).join('\r\n');
}

/** A fenced block's language → the sheet it holds, if any (```csv · ```tsv). */
export function sheetSourceOfLanguage(lang: string | null | undefined): SheetSource | null {
  const l = (lang ?? '').toLowerCase();
  return l === 'csv' ? 'csv' : l === 'tsv' ? 'tsv' : null;
}

const SHEET_MEDIA: Record<string, SheetSource> = { 'text/csv': 'csv', 'text/tab-separated-values': 'tsv' };

/** Tables a tool result carries as MCP resources (`{uri, mimeType: text/csv, text}`) — the file the turn wrote. */
export function mcpResultSheets(rawOutput: unknown): Array<{ name: string; source: SheetSource; text: string }> {
  const out: Array<{ name: string; source: SheetSource; text: string }> = [];
  const visit = (node: unknown, depth: number): void => {
    if (depth > 5 || node === null || typeof node !== 'object') return;
    if (Array.isArray(node)) { for (const v of node) visit(v, depth + 1); return; }
    const rec = node as Record<string, unknown>;
    const uri = typeof rec.uri === 'string' ? rec.uri : '';
    const media = typeof rec.mimeType === 'string' ? rec.mimeType.split(';')[0]!.trim().toLowerCase() : '';
    const byExt = /\.tsv$/i.test(uri) ? 'tsv' : /\.csv$/i.test(uri) ? 'csv' : null;
    const source = SHEET_MEDIA[media] ?? byExt;
    if (source && typeof rec.text === 'string' && rec.text.trim()) {
      out.push({ name: uri ? decodeURIComponent(uri.split(/[\\/]/).pop()!) : `table.${source}`, source, text: rec.text });
      return;
    }
    for (const v of Object.values(rec)) visit(v, depth + 1);
  };
  visit(rawOutput, 0);
  return out;
}

/** The image viewer's «Open in browser»: the desktop opens it in its built-in browser (elanous://open-in-browser),
 *  a browser tab opens a new tab. Only http(s) pictures — a data: picture is saved, not opened. */
export function openInBrowserHref(src: string, desktop: boolean): string | null {
  if (!/^https?:\/\//i.test(src)) return null;
  return desktop ? `elanous://open-in-browser?url=${encodeURIComponent(src)}` : src;
}

/** A file name for «Save» from the picture's address or type. */
export function imageFileName(src: string, mediaType: string, index: number): string {
  const ext = (mediaType.split('/')[1] ?? 'png').replace('jpeg', 'jpg').replace(/[^a-z0-9]/gi, '') || 'png';
  if (/^https?:\/\//i.test(src)) {
    try {
      const last = decodeURIComponent(new URL(src).pathname.split('/').pop() ?? '');
      if (/\.[a-z0-9]{2,5}$/i.test(last)) return last;
    } catch { /* fall through */ }
  }
  return `elanous-image-${index + 1}.${ext}`;
}

/** Number formatting for the Sum row (keeps the cells' decimals). */
export function formatSum(n: number): string {
  return n.toLocaleString('en-US', { maximumFractionDigits: 6 });
}
