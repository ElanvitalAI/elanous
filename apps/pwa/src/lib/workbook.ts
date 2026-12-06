// DESKTOP-CHAT-RICH-WIDGETS round 2 — spreadsheets as sheets: an .xlsx/.xls file a tool returned, or a Google Sheets
// link the answer gives on its own line, opens as the same sheet widget with a tab picker; «Download xlsx» saves the
// sheet (edits included) back as a workbook with real number cells. The reader is SheetJS (xlsx, loaded only when a
// workbook shows — no cost to a chat without one). Widget choice comes from the file's media type or the link's address,
// never from guessing at text.

import { cellNumber, SHEET_MAX_COLUMNS, SHEET_MAX_ROWS, sheetFromCells, type Sheet } from './rich-widgets';

export interface WorkbookTab { name: string; sheet: Sheet | null }
export interface Workbook { name: string; tabs: WorkbookTab[] }

/** A workbook bigger than this is not read in the chat (the file still downloads). */
export const WORKBOOK_MAX_BYTES = 20 * 1024 * 1024;

const loadXlsx = () => import('xlsx');

/** The bytes of an .xlsx/.xls/.ods file → its tabs, each read as a sheet (null when a tab holds no table). */
export async function workbookFromBytes(bytes: Uint8Array, name: string): Promise<Workbook> {
  if (bytes.byteLength > WORKBOOK_MAX_BYTES) throw new Error('This workbook is too large to show in the chat.');
  const XLSX = await loadXlsx();
  // A small file can declare a huge cell range: rows are cut at read (sheetRows) and the range is clamped to the sheet's
  // own limits before any cell is visited — one row past SHEET_MAX_ROWS so the sheet still says «cut to the first rows».
  const book = XLSX.read(bytes, { type: 'array', cellFormula: false, cellHTML: false, cellStyles: false, sheetRows: SHEET_MAX_ROWS + 2 });
  return workbookFromBook(XLSX, book, name);
}

type XlsxModule = Awaited<ReturnType<typeof loadXlsx>>;
type XlsxBook = ReturnType<XlsxModule['read']>;

/** A parsed workbook → its tabs as sheets, every tab's declared range clamped to what a sheet shows. */
export function workbookFromBook(XLSX: XlsxModule, book: XlsxBook, name: string): Workbook {
  const tabs = book.SheetNames.map((tab) => {
    const ws = book.Sheets[tab];
    const ref = ws?.['!ref'];
    let cells: string[][] = [];
    let rowsCut = false;
    if (ws && ref) {
      const range = XLSX.utils.decode_range(ref);
      // sheetRows stops reading at a row position; the sheet's full range (!fullref) says whether rows were left out.
      const full = ws['!fullref'] ? XLSX.utils.decode_range(ws['!fullref']) : range;
      rowsCut = full.e.r > range.e.r;
      range.e.r = Math.min(range.e.r, range.s.r + SHEET_MAX_ROWS + 1);
      // One column past the limit is kept so the sheet knows columns were cut (it says so).
      range.e.c = Math.min(range.e.c, range.s.c + SHEET_MAX_COLUMNS);
      cells = (XLSX.utils.sheet_to_json(ws, { header: 1, raw: false, defval: '', blankrows: false, range }) as unknown[][])
        .map((r) => r.map((c) => (c == null ? '' : String(c))));
    }
    const sheet = sheetFromCells(cells, `${name.replace(/\.(xlsx|xlsm|xls|ods)$/i, '')} · ${tab}`);
    return { name: tab, sheet: sheet && rowsCut ? { ...sheet, truncated: true } : sheet };
  });
  return { name, tabs };
}

/** The sheet as an .xlsx file: number cells stay numbers (Excel sums them), the rest text; the totals row last (left out
 *  of a filtered export — it counts every row). */
export async function sheetToXlsx(sheet: Sheet, rows: string[][] = sheet.rows, withTotals = true): Promise<Uint8Array> {
  const XLSX = await loadXlsx();
  // A percent cell («12%») is written as 0.12 shown as a percent, so Excel reads the same value the sheet showed.
  const typed = (r: string[]) => r.map((c, i) => {
    const n = sheet.columns[i]?.type === 'number' ? cellNumber(c) : null;
    return n === null ? c : c.trim().endsWith('%') ? { t: 'n', v: n / 100, z: '0.##%' } : n;
  });
  const aoa = [sheet.columns.map((c) => c.name), ...rows.map(typed), ...(sheet.totals && withTotals ? [typed(sheet.totals)] : [])];
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet(aoa), sheetTabName(sheet.name));
  return new Uint8Array(XLSX.write(book, { type: 'array', bookType: 'xlsx', compression: true }) as ArrayBuffer);
}

/** Excel tab names: ≤31 characters, none of : \ / ? * [ ]. */
function sheetTabName(name: string): string {
  const base = (name.split(' · ').pop() ?? name).replace(/\.(csv|tsv|xlsx|xls)$/i, '');
  return ([...base].filter((ch) => !':\\/?*[]'.includes(ch)).join('').slice(0, 31)) || 'Sheet1';
}

export const XLSX_MEDIA = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const WORKBOOK_MEDIA = new Set([XLSX_MEDIA, 'application/vnd.ms-excel', 'application/vnd.oasis.opendocument.spreadsheet']);
const WORKBOOK_EXT = new Set(['xlsx', 'xlsm', 'xls', 'ods']);

/** Workbooks a tool result carries as MCP resources (`{uri, mimeType, blob: base64}`) — the file the turn wrote. */
export function mcpResultWorkbooks(rawOutput: unknown): Array<{ name: string; data: string }> {
  const out: Array<{ name: string; data: string }> = [];
  const visit = (node: unknown, depth: number): void => {
    if (depth > 5 || node === null || typeof node !== 'object') return;
    if (Array.isArray(node)) { for (const v of node) visit(v, depth + 1); return; }
    const rec = node as Record<string, unknown>;
    const uri = typeof rec.uri === 'string' ? rec.uri : '';
    const media = typeof rec.mimeType === 'string' ? rec.mimeType.split(';')[0]!.trim().toLowerCase() : '';
    const file = fileNameOfUri(uri);
    const ext = file.includes('.') ? file.split('.').pop()!.toLowerCase() : '';
    if ((WORKBOOK_MEDIA.has(media) || WORKBOOK_EXT.has(ext)) && typeof rec.blob === 'string' && rec.blob) {
      out.push({ name: file || 'workbook.xlsx', data: rec.blob });
      return;
    }
    for (const v of Object.values(rec)) visit(v, depth + 1);
  };
  visit(rawOutput, 0);
  return out;
}

/** The file name of a resource address: the path's last part, without ?query or #hash, percent-decoded when it can be. */
export function fileNameOfUri(uri: string): string {
  if (!uri) return '';
  const last = uri.split(/[?#]/)[0]!.split(/[\\/]/).pop() ?? '';
  try { return decodeURIComponent(last); } catch { return last; }
}

export function base64ToBytes(data: string): Uint8Array {
  const bin = atob(data.replace(/\s+/g, ''));
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

/** A Google Sheets address → the document id and the whole-workbook export (every tab, for the tab picker). */
export interface GoogleSheetLink { id: string; gid: string | null; exportUrl: string; openUrl: string }
export function googleSheetLink(href: string | undefined): GoogleSheetLink | null {
  if (!href) return null;
  let url: URL;
  try { url = new URL(href); } catch { return null; }
  if (url.protocol !== 'https:' || url.hostname !== 'docs.google.com') return null;
  const parts = url.pathname.split('/').filter(Boolean);
  const at = parts.indexOf('spreadsheets');
  // /spreadsheets/d/<id>/… (also /spreadsheets/u/0/d/<id>)
  const d = parts.indexOf('d', at + 1);
  const id = at >= 0 && d > at ? parts[d + 1] : undefined;
  if (!id || id === 'e') return null; // «published to the web» links (/d/e/…) have no export by id
  const gid = new URLSearchParams(url.hash.slice(1)).get('gid') ?? url.searchParams.get('gid');
  return {
    id, gid,
    exportUrl: `https://docs.google.com/spreadsheets/d/${encodeURIComponent(id)}/export?format=xlsx`,
    openUrl: url.toString(),
  };
}
