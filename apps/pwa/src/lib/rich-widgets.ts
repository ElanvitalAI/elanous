// DESKTOP-CHAT-RICH-WIDGETS (대표 12-04 12:43 «people want to see screenshots in the chat, not go to the browser; the answer
// itself must carry image widgets, and sheet widgets too») — the pure half of the chat's rich widgets: reading a CSV/TSV
// table out of an answer or a tool result, column types, the totals row (and whether it adds up), sort, copy/download text,
// and the image viewer's «open in the built-in browser» address. One renderer for every chat surface (web · desktop), no
// second stack (neighbour DESKTOP-INLINE-REVIEW-CARDS reuses it).

import { checkGrid, rowRole } from '../../../../src/widget-sums/grid-sums';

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
  /** How many columns the totals row was actually checked on (a number column whose totals cell is a number). 0 with a
   *  totals row = nothing to check — never shown as «matches». */
  totalsChecked: number;
  /** Columns whose totals cell holds a number but whose rows are not all numbers (an edit made one text): not checked,
   *  and the check line names them — a partial check never reads as a full «matches». */
  totalsUnchecked: number[];
  /** Per column: the sum of the rows (number columns) — shown as «Sum» when the table has no totals row. */
  sums: Array<number | null>;
  truncated: boolean;
}

export type SheetSource = 'csv' | 'tsv';

export interface InlineDecision {
  id?: string;
  title: string;
  background: string[];
  options: Array<{ id: string; label: string; consequence?: string }>;
  /** No recommendation in the source → `{ skipped: true, reason }` (never an invented pick). */
  recommendation: { option: string; why: string } | { skipped: true; reason: string };
  deadline: string;
  source?: string;
}

export function parseInlineDecision(value: unknown): InlineDecision | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const v = value as Record<string, unknown>;
  const background = typeof v.background === 'string' ? v.background.split('\n') : v.background;
  const options = v.options;
  const raw = v.recommendation;
  // A decision with no recommendation in its source is still a decision: null / { skipped: true, reason } render the card
  // without a «Recommended» mark. Anything else must be a real pick of an existing option.
  let recommendation: InlineDecision['recommendation'];
  if (raw === null || raw === undefined) recommendation = { skipped: true, reason: 'No recommendation in the source' };
  else if (typeof raw !== 'object' || Array.isArray(raw)) return null;
  else {
    const r = raw as Record<string, unknown>;
    if (r.skipped === true) recommendation = { skipped: true, reason: typeof r.reason === 'string' && r.reason ? r.reason : 'No recommendation in the source' };
    else if (typeof r.option === 'string' && typeof r.why === 'string' && Array.isArray(options)
      && options.some(o => o && typeof o === 'object' && (o as { id?: unknown }).id === r.option)) recommendation = { option: r.option, why: r.why };
    else return null;
  }
  if (typeof v.title !== 'string' || !v.title.trim() || !Array.isArray(background) || background.length > 3
    || !background.every(line => typeof line === 'string') || !Array.isArray(options) || options.length === 0
    || !options.every(o => o && typeof o.id === 'string' && o.id && typeof o.label === 'string' && o.label
      && (o.consequence === undefined || typeof o.consequence === 'string'))
    || typeof v.deadline !== 'string'
    || !Number.isFinite(Date.parse(v.deadline)) || (v.id !== undefined && typeof v.id !== 'string')
    || (v.source !== undefined && typeof v.source !== 'string')) return null;
  return { ...v, title: v.title, background, options, recommendation, deadline: v.deadline } as InlineDecision;
}

export function parseDecisionJson(text: string): InlineDecision | null {
  try { return parseInlineDecision(JSON.parse(text)); } catch { return null; }
}

/** A ```decision block may carry one card, a JSON array of cards, or one card per line (JSON lines). Every entry must be a valid
 *  card, or the whole block stays a plain code block (never a half-rendered set). */
export function parseDecisionBlock(text: string): InlineDecision[] {
  const one = parseDecisionJson(text);
  if (one) return [one];
  const all = (items: unknown[]): InlineDecision[] => {
    const cards = items.map(item => parseInlineDecision(item));
    return cards.length > 0 && cards.every(Boolean) ? cards as InlineDecision[] : [];
  };
  try { const v = JSON.parse(text); if (Array.isArray(v)) return all(v); } catch { /* not one JSON value — try lines */ }
  const lines = text.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
  if (lines.length < 2) return [];
  try { return all(lines.map(l => JSON.parse(l))); } catch { return []; }
}

/** A tool's explicit .decisions.json artifact; malformed entries stay out of the transcript widget. */
export function mcpResultDecisions(raw: unknown): InlineDecision[] {
  const found: InlineDecision[] = [];
  const visit = (node: unknown, depth: number): void => {
    if (depth > 5 || !node || typeof node !== 'object') return;
    if (Array.isArray(node)) { node.forEach(item => visit(item, depth + 1)); return; }
    const rec = node as Record<string, unknown>;
    const uri = typeof rec.uri === 'string' ? rec.uri : typeof rec.path === 'string' ? rec.path : '';
    if (/\.decisions\.json$/i.test(uri)) {
      try {
        const data = typeof rec.text === 'string' ? JSON.parse(rec.text) : rec.decisions;
        if (Array.isArray(data)) data.forEach(item => { const card = parseInlineDecision(item); if (card) found.push(card); });
      } catch { /* malformed artifact falls back to tool output */ }
      return;
    }
    Object.values(rec).forEach(item => visit(item, depth + 1));
  };
  visit(raw, 0);
  return found;
}

export function pdfHref(value: string): string | null {
  const trimmed = value.trim();
  if (/^https?:\/\//i.test(trimmed) || /^file:\/\//i.test(trimmed)) {
    try { return /\.pdf$/i.test(new URL(trimmed).pathname) ? trimmed : null; } catch { return null; }
  }
  // A bare path only: no whitespace (a sentence that ends in «report.pdf» is prose, not a document) — `/`, `./`, `../`,
  // `~/` or a plain file name.
  return /^(?:\.{0,2}\/|~\/)?[^\s:<>]+\.pdf$/i.test(trimmed) ? trimmed : null;
}

export function mcpResultPdfs(raw: unknown): Array<{ href: string; pages?: number }> {
  const found: Array<{ href: string; pages?: number }> = [];
  const visit = (node: unknown, depth: number): void => {
    if (typeof node === 'string') { const href = pdfHref(node); if (href) found.push({ href }); return; }
    if (depth > 5 || !node || typeof node !== 'object') return;
    if (Array.isArray(node)) { node.forEach(item => visit(item, depth + 1)); return; }
    const rec = node as Record<string, unknown>;
    const href = [rec.uri, rec.url, rec.path].find(v => typeof v === 'string' && pdfHref(v));
    if (typeof href === 'string') {
      found.push({ href, ...(Number.isInteger(rec.pageCount) && (rec.pageCount as number) > 0 ? { pages: rec.pageCount as number } : {}) });
      return;
    }
    Object.values(rec).forEach(item => visit(item, depth + 1));
  };
  visit(raw, 0);
  return found;
}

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

/** What a line is by its name: «총액» and «Amount due» are totals as much as «합계». */
const roleOf = (row: string[]): ReturnType<typeof rowRole> => rowRole(row.find((c) => c.trim() && cellNumber(c) === null) ?? '');
/** A line that says again what stands above it: adding it once more would count it twice. */
const saidAgain = (row: string[]): boolean => ['subtotal', 'total'].includes(roleOf(row)) || /^(?:평균|average|avg|mean)$/iu.test(row[0]?.trim() ?? '');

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
  const all = parseDelimited(text.replace(/^\uFEFF/, ''), source === 'tsv' ? '\t' : ',');
  return sheetFromCells(all, name);
}

/** A grid of cells (first row = header) → a sheet: the CSV/TSV reader and the workbook reader share it. */
export function sheetFromCells(all: string[][], name: string): Sheet | null {
  if (all.length < 2) return null;
  const widest = Math.max(...all.map((r) => r.length));
  const width = Math.min(SHEET_MAX_COLUMNS, widest);
  if (width < 2) return null;
  const pad = (r: string[]) => Array.from({ length: width }, (_, i) => (r[i] ?? '').trim());
  const header = pad(all[0]!);
  let body = all.slice(1).map(pad);
  // Cut rows or columns → the sheet says «cut to the first rows/columns» (never a silent part of the table).
  const truncated = body.length > SHEET_MAX_ROWS || widest > SHEET_MAX_COLUMNS;
  if (body.length > SHEET_MAX_ROWS) body = body.slice(0, SHEET_MAX_ROWS);
  let totals: string[] | undefined;
  const last = body[body.length - 1];
  if (last && body.length > 1 && (last.some((c) => TOTALS_RE.test(c)) || roleOf(last) === 'total')) { totals = last; body = body.slice(0, -1); }
  return sheetFromGrid(name, header.map((h, i) => h || `Column ${i + 1}`), body, totals, truncated);
}

/** Header + body (+ the table's own totals row) → column types, sums, and whether the totals row adds up. Edits rebuild
 *  through here, so a changed cell re-checks the totals at once. */
export function sheetFromGrid(name: string, header: string[], body: string[][], totals?: string[], truncated = false): Sheet {
  const columns = header.map((h, i) => ({ name: h, type: columnType(body.map((r) => r[i] ?? '')) }));
  const counted = body.filter((row) => !saidAgain(row));
  const sums = columns.map((c, i) => c.type === 'number'
    ? tidy(counted.reduce((acc, r) => acc + (cellNumber(r[i] ?? '') ?? 0), 0))
    : null);
  let totalsChecked = 0;
  const totalsUnchecked = totals
    ? columns.flatMap((c, i) => (c.type !== 'number' && cellNumber(totals[i] ?? '') !== null ? [i] : []))
    : [];
  // A bill has a subtotal, a tax or a discount between its rows and its total, and a price for one is never added up: the same reading as
  // the check of the answer. Asked only when the plain sum of the rows is not the total, and only a cell it really looked at is let through.
  let fits: Set<number> | undefined;
  const bill = (): Set<number> => {
    if (!fits) {
      const { faults, roles, judged } = checkGrid([header, ...body, totals!]);
      for (const one of faults) if (one.row === body.length + 1 && one.should !== null && sums[one.column] !== null) sums[one.column] = one.should; // «≠» says what it should be
      fits = new Set(roles.at(-1) === 'total' ? header.flatMap((_, i) => (judged.has(`${body.length}:${i}`) && !faults.some((one) => one.column === i) ? [i] : [])) : []);
    }
    return fits;
  };
  const totalsMismatch = columns.map((c, i) => {
    if (!totals || c.type !== 'number') return false;
    const raw = (totals[i] ?? '').trim();
    const said = cellNumber(raw);
    // A totals cell edited to words in a number column does not add up to anything: flagged, not skipped.
    if (said === null) return raw !== '';
    totalsChecked += 1;
    return Math.abs(said - sums[i]!) > 1e-6 * Math.max(1, Math.abs(said)) && !bill().has(i);
  });
  return { name, columns, rows: body, ...(totals ? { totals } : {}), totalsMismatch, totalsChecked, totalsUnchecked, sums, truncated };
}

/** One cell changed (row = index into sheet.rows; a row index of -1 is the totals row) → the rebuilt sheet. */
export function editSheet(sheet: Sheet, row: number, column: number, value: string): Sheet {
  const header = sheet.columns.map((c) => c.name);
  const put = (r: string[]) => r.map((c, i) => (i === column ? value.trim() : c));
  if (row === -1) return sheetFromGrid(sheet.name, header, sheet.rows, sheet.totals ? put(sheet.totals) : undefined, sheet.truncated);
  const rows = sheet.rows.map((r, i) => (i === row ? put(r) : r));
  return sheetFromGrid(sheet.name, header, rows, sheet.totals, sheet.truncated);
}

/** Sort by one column (numbers as numbers, the rest by text); the totals row never moves. */
export function sortRows(sheet: Sheet, column: number, direction: 'asc' | 'desc'): string[][] {
  return sortOrder(sheet, sheet.rows.map((_, i) => i), column, direction).map((i) => sheet.rows[i]!);
}

/** The same sort over row indices — so an edit made in a sorted or filtered view lands on the right row. */
export function sortOrder(sheet: Sheet, order: number[], column: number, direction: 'asc' | 'desc'): number[] {
  const type = sheet.columns[column]?.type ?? 'text';
  const sign = direction === 'asc' ? 1 : -1;
  const cell = (i: number) => sheet.rows[i]?.[column] ?? '';
  return [...order].sort((ia, ib) => {
    if (type === 'number') {
      const x = cellNumber(cell(ia)); const y = cellNumber(cell(ib));
      if (x === null && y === null) return 0;
      if (x === null) return 1;
      if (y === null) return -1;
      return (x - y) * sign;
    }
    return cell(ia).localeCompare(cell(ib), undefined, { numeric: true }) * sign;
  });
}

/** Search the sheet: every word must appear (case ignored) in the chosen column, or anywhere in the row when
 *  column is null. Returns the row indices kept, in order. */
export function filterOrder(sheet: Sheet, query: string, column: number | null): number[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const all = sheet.rows.map((_, i) => i);
  if (words.length === 0) return all;
  return all.filter((i) => {
    const r = sheet.rows[i]!;
    const hay = (column === null ? r.join('\u0000') : (r[column] ?? '')).toLowerCase();
    return words.every((w) => hay.includes(w));
  });
}

/** A number column → the chart it reads as: a date column along x makes a line (over time), otherwise each row's
 *  first text cell labels a bar. One series, so no legend; points with no number are left out (and counted). */
export interface ChartPoint { label: string; value: number }
export interface ChartPlan {
  kind: 'bar' | 'line';
  valueColumn: number;
  labelColumn: number | null;
  points: ChartPoint[];
  /** Rows left out because the value cell is not a number. */
  skipped: number;
  /** More rows than the chart draws — it shows the first CHART_MAX_POINTS. */
  cut: boolean;
}
export const CHART_MAX_BARS = 30;
export const CHART_MAX_POINTS = 400;

export function chartPlan(sheet: Sheet, rows: string[][], valueColumn: number): ChartPlan | null {
  if (sheet.columns[valueColumn]?.type !== 'number') return null;
  const dateColumn = sheet.columns.findIndex((c) => c.type === 'date');
  const textColumn = sheet.columns.findIndex((c, i) => c.type === 'text' && i !== valueColumn);
  const kind: ChartPlan['kind'] = dateColumn >= 0 ? 'line' : 'bar';
  const labelColumn = dateColumn >= 0 ? dateColumn : textColumn >= 0 ? textColumn : null;
  let points: ChartPoint[] = [];
  let skipped = 0;
  rows.forEach((r, i) => {
    const value = cellNumber(r[valueColumn] ?? '');
    if (value === null) { skipped += 1; return; }
    points.push({ label: labelColumn === null ? String(i + 1) : (r[labelColumn] ?? ''), value });
  });
  if (kind === 'line') points.sort((a, b) => a.label.localeCompare(b.label));
  const max = kind === 'line' ? CHART_MAX_POINTS : CHART_MAX_BARS;
  const cut = points.length > max;
  if (cut) points = points.slice(0, max);
  if (points.length === 0) return null;
  return { kind, valueColumn, labelColumn, points, skipped, cut };
}

/** Clean axis ticks from the lowest value (or 0) to the highest — 0 / 1,000 / 2,000, never 0 / 1,137 / 2,274. */
export function niceTicks(min: number, max: number, count = 4): number[] {
  const lo = Math.min(0, min);
  const hi = Math.max(0, max);
  if (hi === lo) return [lo];
  const raw = (hi - lo) / count;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw)!;
  const ticks: number[] = [];
  for (let v = Math.floor(lo / step) * step; v <= hi + step * 1e-9; v += step) ticks.push(tidy(v));
  if (ticks[ticks.length - 1]! < hi) ticks.push(tidy(ticks[ticks.length - 1]! + step));
  return ticks;
}

/** Axis numbers: in full under 10,000, compact above (12K · 3.4M). */
export function compactNumber(n: number): string {
  const a = Math.abs(n);
  if (a < 10_000) return n.toLocaleString('en-US', { maximumFractionDigits: 2 });
  const [d, s] = a >= 1e9 ? [1e9, 'B'] : a >= 1e6 ? [1e6, 'M'] : [1e3, 'K'];
  return `${n < 0 ? '-' : ''}${Number((a / (d as number)).toFixed(1))}${s}`;
}

/** The whole table as TSV — what «Copy» puts on the clipboard (pastes into Excel/Sheets as cells). */
export function sheetToTsv(sheet: Sheet, rows: string[][] = sheet.rows, withTotals = true): string {
  const line = (r: string[]) => r.map((c) => c.replace(/[\t\n\r]+/g, ' ')).join('\t');
  return [sheet.columns.map((c) => c.name), ...rows, ...(sheet.totals && withTotals ? [sheet.totals] : [])].map(line).join('\n');
}

/** The whole table as CSV — what «Download» saves (Excel opens it). Formula-looking cells stay text (no CSV injection). */
export function sheetToCsv(sheet: Sheet, rows: string[][] = sheet.rows, withTotals = true): string {
  const cell = (c: string) => {
    const safe = /^[=+\-@]/.test(c) && cellNumber(c) === null ? `'${c}` : c;
    return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
  };
  return '﻿' + [sheet.columns.map((c) => c.name), ...rows, ...(sheet.totals && withTotals ? [sheet.totals] : [])]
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

/** Only the structured proposal from propose_schedule selects the card. */
export function scheduleProposalFromOutput(raw: unknown): import('../../../../src/domains/chat-schedule-types').ScheduleProposal | null {
  const visit = (value: unknown, depth: number): import('../../../../src/domains/chat-schedule-types').ScheduleProposal | null => {
    if (depth > 5) return null;
    if (typeof value === 'string') { try { return visit(JSON.parse(value), depth + 1); } catch { return null; } }
    if (!value || typeof value !== 'object') return null;
    if (Array.isArray(value)) { for (const item of value) { const found = visit(item, depth + 1); if (found) return found; } return null; }
    const rec = value as Record<string, unknown>;
    if (rec.proposal && typeof rec.proposal === 'object') {
      const p = rec.proposal as Record<string, unknown>;
      if (typeof p.id === 'string' && typeof p.title === 'string' && typeof p.rule === 'string' && typeof p.timezone === 'string' && typeof p.humanRule === 'string' && Array.isArray(p.nextRuns) && p.nextRuns.every(s => typeof s === 'string') && p.action && typeof p.action === 'object') return p as unknown as import('../../../../src/domains/chat-schedule-types').ScheduleProposal;
    }
    for (const item of Object.values(rec)) { const found = visit(item, depth + 1); if (found) return found; }
    return null;
  };
  return visit(raw, 0);
}

export function scheduleErrorFromOutput(raw: unknown): string | null {
  const visit = (value: unknown, depth: number): string | null => {
    if (depth > 5) return null;
    if (typeof value === 'string') { try { return visit(JSON.parse(value), depth + 1); } catch { return null; } }
    if (!value || typeof value !== 'object') return null;
    if (Array.isArray(value)) { for (const item of value) { const reason = visit(item, depth + 1); if (reason) return reason; } return null; }
    const rec = value as Record<string, unknown>;
    if (typeof rec.error === 'string') return rec.error;
    for (const item of Object.values(rec)) { const reason = visit(item, depth + 1); if (reason) return reason; }
    return null;
  };
  return visit(raw, 0);
}

/** The image viewer's «Open in browser»: the desktop opens it in its built-in browser (elanous://open-in-browser),
 *  a browser tab opens a new tab. Only http(s) pictures — a data: picture is saved, not opened. */
export function openInBrowserHref(src: string, desktop: boolean): string | null {
  if (!/^https?:\/\//i.test(src)) return null;
  return desktop ? `elanous://open-in-browser?url=${encodeURIComponent(src)}` : src;
}

/** DESKTOP-DIRECTOR-CHAT — a web link in an answer (a design mock-up · a PR · a preview build) opens in the desktop's
 *  built-in browser beside the chat, not in another app. The shell's own pages (same origin) and non-web links keep their
 *  href; on the web every link stays as written. The desktop falls back to the system browser when it has no browser pane. */
/** DESKTOP-DIRECTOR-CHAT — a file the turn wrote on the daemon's machine (a file:// address · a drive path) is fetched
 *  from the daemon (`/v1/project-files/raw` · only inside a project folder), so the chat shows it wherever it runs. */
const PROJECT_FILE_KINDS = /\.(png|jpe?g|gif|webp|svg|pdf|html?)$/i;
export function projectFileSrc(src: string): string | null {
  let path = src.trim();
  const fromFileUrl = /^file:\/\//i.test(path);
  if (fromFileUrl) {
    try { path = decodeURIComponent(new URL(path).pathname); } catch { return null; }
    if (/^\/[A-Za-z]:\//.test(path)) path = path.slice(1);
  }
  // A root-relative address (/assets/logo.png · /tmp/logo.png) is always a web address — no folder-name guessing. A file
  // on the daemon's machine is said explicitly: a file:// address, or a drive path (C:\\…), which no web path can be.
  const absolute = (fromFileUrl && path.startsWith('/')) || /^[A-Za-z]:[\\/]/.test(path);
  if (!absolute || !PROJECT_FILE_KINDS.test(path)) return null;
  return `/v1/project-files/raw?path=${encodeURIComponent(path)}`;
}

export function chatLinkHref(href: string | undefined, desktop: boolean, shellOrigin?: string): string | undefined {
  const local = href ? projectFileSrc(href) : null;
  if (local) return desktop && shellOrigin ? openInBrowserHref(shellOrigin + local, true) ?? local : local;
  if (!href || !desktop || !/^https?:\/\//i.test(href)) return href;
  try {
    if (shellOrigin && new URL(href).origin === shellOrigin) return href;
  } catch {
    return href;
  }
  return openInBrowserHref(href, true) ?? href;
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

/** CANVAS-CHAT-TO-CANVAS — only the structured `weave` card from the `author_weave` tool selects the Weave draft card
 *  (src/graph-v2/author/chat-weave.ts). A malformed payload is no card — the tool's text answer still shows. */
export function weaveDraftFromOutput(raw: unknown): import('../../../../src/graph-v2/author/chat-weave-types').WeaveDraftCard | null {
  const checkNames = ['schema', 'lint', 'cap', 'scope', 'dryRun'];
  const visit = (value: unknown, depth: number): import('../../../../src/graph-v2/author/chat-weave-types').WeaveDraftCard | null => {
    if (depth > 5) return null;
    if (typeof value === 'string') { try { return visit(JSON.parse(value), depth + 1); } catch { return null; } }
    if (!value || typeof value !== 'object') return null;
    if (Array.isArray(value)) { for (const item of value) { const found = visit(item, depth + 1); if (found) return found; } return null; }
    const rec = value as Record<string, unknown>;
    const w = rec.weave as Record<string, unknown> | undefined;
    if (w && typeof w === 'object' && typeof w.draftId === 'string' && /^[a-f0-9]{20}$/.test(w.draftId) && typeof w.request === 'string'
      && typeof w.draftYaml === 'string' && typeof w.applicable === 'boolean' && typeof w.nodeCount === 'number'
      && Array.isArray(w.nodes) && Array.isArray(w.edges) && Array.isArray(w.reasons) && w.reasons.every(r => typeof r === 'string')
      && w.checks && typeof w.checks === 'object' && checkNames.every(n => typeof (w.checks as Record<string, { pass?: unknown }>)[n]?.pass === 'boolean'))
      return w as unknown as import('../../../../src/graph-v2/author/chat-weave-types').WeaveDraftCard;
    for (const item of Object.values(rec)) { const found = visit(item, depth + 1); if (found) return found; }
    return null;
  };
  return visit(raw, 0);
}

/** An ambiguous card name is a choice, not an authored draft. */
export function weaveChoiceFromOutput(raw: unknown): import('../../../../src/graph-v2/author/chat-weave-types').WeaveCardChoice | null {
  const visit = (value: unknown, depth: number): import('../../../../src/graph-v2/author/chat-weave-types').WeaveCardChoice | null => {
    if (depth > 5) return null;
    if (typeof value === 'string') { try { return visit(JSON.parse(value), depth + 1); } catch { return null; } }
    if (!value || typeof value !== 'object') return null;
    if (Array.isArray(value)) { for (const item of value) { const result = visit(item, depth + 1); if (result) return result; } return null; }
    const record = value as Record<string, unknown>;
    const choice = record.choice as Record<string, unknown> | undefined;
    if (choice && typeof choice.draftId === 'string' && /^[a-f0-9]{20}$/.test(choice.draftId)
      && typeof choice.request === 'string' && typeof choice.cardName === 'string' && Array.isArray(choice.nodes)
      && choice.nodes.length > 1 && choice.nodes.every((node: unknown) => !!node && typeof node === 'object'
        && typeof (node as { id?: unknown }).id === 'string' && typeof (node as { type?: unknown }).type === 'string'
        && ((node as { label?: unknown }).label === undefined || typeof (node as { label?: unknown }).label === 'string')))
      return choice as unknown as import('../../../../src/graph-v2/author/chat-weave-types').WeaveCardChoice;
    for (const item of Object.values(record)) { const result = visit(item, depth + 1); if (result) return result; }
    return null;
  };
  return visit(raw, 0);
}

/** The chat tool's own name (a bridged MCP name ends with it). */
export function isAuthorWeaveTool(name: string): boolean {
  return name === 'author_weave' || name.endsWith('__author_weave');
}
