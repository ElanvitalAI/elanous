'use client';

// DESKTOP-CHAT-RICH-WIDGETS — a table the turn produced (a ```csv / ```tsv block in the answer, or a CSV/TSV file a tool
// returned) shows as a sheet in the chat: scrollable, column types, the totals row (checked against the rows) or a Sum row,
// sort by a column, Copy (pastes into Excel/Sheets as cells), Download CSV (opens in Excel). Product text is English.
// Round 2 (대표 12-06 «decide inside the chat · click only for what needs high resolution»): search (all columns or one),
// edit a cell (the totals check re-runs at once), a number column → chart, and «Expand» — the same view, same state,
// in the side panel. One renderer for web and desktop.

import { useLayoutEffect, useMemo, useRef, useState, type ClipboardEvent, type KeyboardEvent, type ReactNode } from 'react';
import {
  editSheet, filterOrder, formatSum, SHEET_MAX_COLUMNS, SHEET_MAX_ROWS, SHEET_PREVIEW_ROWS, sheetFromText, sheetToCsv, sheetToTsv, sortOrder,
  type Sheet, type SheetSource,
} from '@/lib/rich-widgets';
import { addsUp, grouped, groupedColumns, saysNothing, wholeLines } from '@/lib/sheet-show';
import { pickedAsWritten } from '@/lib/sheet-copy';
import { Sheet as SidePanel, SheetContent, SheetTitle } from '@/components/ui/sheet';
import { SheetChart } from './SheetChart';
import { DownloadXlsx } from './DownloadXlsx';
import { screenWords, useWords, type Words } from '@/lib/screen-words';

const plainWords: Words = (text, values) => screenWords(text, false, values);
/** The check line: does not match · nothing to check · matches — and names the columns it could not check. */
export function totalsCheckWords(sheet: Sheet, mismatch: boolean, t: Words = plainWords): string {
  const head = mismatch ? t('The totals row does not match the rows.')
    : sheet.totalsChecked === 0 ? t('The totals row has no numbers to check.') : t('The totals row matches the rows.');
  const skipped = sheet.totalsUnchecked.map((i) => sheet.columns[i]?.name ?? '').filter(Boolean);
  return skipped.length ? `${head} ${t('Not checked: {columns}.', { columns: skipped.join(', ') })}` : head;
}

/** The table in its own scrolling box. The box ends where a line ends and stops scrolling where a line starts, so no line is cut in half. */
function WholeLines({ fill, children, onCopy }: { fill: boolean; children: ReactNode; onCopy: (e: ClipboardEvent) => void }) {
  const room = useRef<HTMLDivElement>(null), box = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const outer = room.current, inner = box.current, table = inner?.querySelector('table');
    if (!outer || !inner || !table || typeof ResizeObserver === 'undefined') return;
    const fit = (): void => {
      const bar = inner.offsetHeight - inner.clientHeight, top = table.getBoundingClientRect().top;
      const most = (fill ? outer.clientHeight : MOST_HEIGHT) - bar;
      const ends: number[] = [];
      for (const line of table.rows) { const end = line.getBoundingClientRect().bottom - top; ends.push(end); if (end > most) break; }
      const head = table.tHead?.getBoundingClientRect().height ?? 0;
      inner.style.maxHeight = `${wholeLines(ends, most) + bar}px`;
      inner.style.scrollPaddingTop = `${head}px`;
    };
    fit();
    const watch = new ResizeObserver(fit);
    watch.observe(table);
    watch.observe(outer);
    return () => watch.disconnect();
  }, [fill]);
  return <div ref={room} className={fill ? 'min-h-0 flex-1' : ''}><div ref={box} data-elanous-sheet-box="" onCopy={onCopy} className="max-h-80 snap-y snap-mandatory overflow-auto">{children}</div></div>;
}
const MOST_HEIGHT = 352; // not-policy: a head and ten lines on a computer, a head and six on a phone

export function SheetWidget({ text, source, name }: { text: string; source: SheetSource; name?: string }) {
  const sheet = useMemo(() => sheetFromText(text, source, name), [text, source, name]);
  if (!sheet) return <pre>{text}</pre>;
  return <SheetView sheet={sheet} />;
}

/** A new table (another answer, a streamed update — a new sheet object) starts fresh: edits, search, sort, chart and panel
 *  all reset. The same sheet object re-rendered keeps them. `header` = controls the caller puts in the title bar (the
 *  workbook's tab picker). */
export function SheetView({ sheet, header }: { sheet: Sheet; header?: ReactNode }) {
  return <SheetViewState key={sheetIdentity(sheet)} sheet={sheet} header={header} />;
}

const SHEET_IDS = new WeakMap<Sheet, number>();
let nextSheetId = 0;
function sheetIdentity(sheet: Sheet): number {
  let id = SHEET_IDS.get(sheet);
  if (id === undefined) { id = ++nextSheetId; SHEET_IDS.set(sheet, id); }
  return id;
}

function SheetViewState({ sheet: initial, header }: { sheet: Sheet; header?: ReactNode }) {
  const t = useWords();
  const [sheet, setSheet] = useState(initial);
  const [edits, setEdits] = useState(0);
  const [sort, setSort] = useState<{ column: number; direction: 'asc' | 'desc' } | null>(null);
  const [query, setQuery] = useState('');
  const [queryColumn, setQueryColumn] = useState<number | null>(null);
  const [all, setAll] = useState(false);
  const [copied, setCopied] = useState(false);
  const [editing, setEditing] = useState<{ row: number; column: number; value: string } | null>(null);
  const numberColumns = sheet.columns.map((c, i) => (c.type === 'number' ? i : -1)).filter((i) => i >= 0);
  const [chartColumn, setChartColumn] = useState<number | null>(null);
  const [expanded, setExpanded] = useState(false);

  const order = useMemo(() => {
    const kept = filterOrder(sheet, query, queryColumn);
    return sort ? sortOrder(sheet, kept, sort.column, sort.direction) : kept;
  }, [sheet, query, queryColumn, sort]);
  const rows = useMemo(() => order.map((i) => sheet.rows[i]!), [order, sheet]);
  const hasNumbers = numberColumns.length > 0;
  const separated = useMemo(() => groupedColumns(sheet), [sheet]);
  /** What a person reads in a cell; the sheet keeps what was written. */
  const seen = (row: readonly string[], column: number, isTotals = false): string =>
    saysNothing(sheet, row, column, isTotals) ? '' : separated[column] ? grouped(row[column] ?? '') : row[column] ?? '';
  const mismatch = sheet.totalsMismatch.some(Boolean);
  const filtered = order.length !== sheet.rows.length;
  // The mark in front (BOM) makes Excel read Korean as Korean. A filtered export carries only the rows shown — the table's totals row (which counts every row) is left out.
  const downloadHref = `data:text/csv;charset=utf-8,%EF%BB%BF${encodeURIComponent(sheetToCsv(sheet, rows, !filtered))}`;
  const downloadName = sheet.name.replace(/\.(tsv|csv|xlsx|xls)$/i, '') + (filtered ? ' (filtered).csv' : '.csv');

  const onSort = (column: number) => setSort((prev) =>
    prev?.column === column ? { column, direction: prev.direction === 'asc' ? 'desc' : 'asc' } : { column, direction: 'asc' });
  const onCopy = async () => {
    try { await navigator.clipboard?.writeText(sheetToTsv(sheet, rows, !filtered)); setCopied(true); setTimeout(() => setCopied(false), 1500); } catch { /* no clipboard */ }
  };
  /** Cells copied by hand are copied as they were written, without the separators added for reading. */
  const onCopyCells = (e: ClipboardEvent) => {
    if (e.target instanceof HTMLInputElement) return;
    const picked = window.getSelection(), table = e.currentTarget.querySelector('table');
    const raw = picked?.rangeCount && table ? pickedAsWritten(picked.getRangeAt(0), table) : null;
    if (raw !== null) { e.preventDefault(); e.clipboardData.setData('text/plain', raw); }
  };
  const commit = () => {
    if (!editing) return;
    const before = editing.row === -1 ? sheet.totals?.[editing.column] : sheet.rows[editing.row]?.[editing.column];
    if (before !== editing.value.trim()) { setSheet(editSheet(sheet, editing.row, editing.column, editing.value)); setEdits((n) => n + 1); }
    setEditing(null);
  };
  const onEditKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') { e.preventDefault(); commit(); }
    if (e.key === 'Escape') { e.preventDefault(); setEditing(null); }
  };
  const cell = (row: number, column: number, value: string, shownAs: string, numeric: boolean, extra?: ReactNode) => {
    const isEditing = editing?.row === row && editing.column === column;
    return isEditing ? (
      <input autoFocus aria-label={t('Edit {column}', { column: sheet.columns[column]?.name ?? '' })} data-elanous-sheet-editor=""
        value={editing.value} onChange={(e) => setEditing({ row, column, value: e.target.value })} onBlur={commit} onKeyDown={onEditKey}
        className={`w-full min-w-16 rounded-sm border border-ring bg-background px-1 ${numeric ? 'text-right' : ''}`} />
    ) : (
      <span role="button" tabIndex={0} data-elanous-sheet-cell={`${row}:${column}`} title={t('Double-click to edit')}
        onDoubleClick={() => setEditing({ row, column, value })}
        onKeyDown={(e) => { if (e.key === 'Enter' || e.key === 'F2') { e.preventDefault(); setEditing({ row, column, value }); } }}
        className="block min-h-5 cursor-text">{shownAs !== value || extra ? <span data-written={value}>{shownAs}</span> : shownAs}{extra}</span>
    );
  };

  const body = (big: boolean) => {
    const shown = all || big ? rows : rows.slice(0, SHEET_PREVIEW_ROWS);
    return (
      <>
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-muted/60 px-2 py-1 text-xs text-muted-foreground">
          <span>
            <span className="font-semibold text-foreground">{sheet.name}</span>
            {` · ${sheet.rows.length === 1 ? t('1 row') : t('{n} rows', { n: sheet.rows.length })} · ${t('{n} columns', { n: sheet.columns.length })}`}
            {sheet.truncated && ` · ${t('Only the first {rows} rows and {columns} columns are shown.', { rows: SHEET_MAX_ROWS, columns: SHEET_MAX_COLUMNS })}`}
            {edits > 0 && <span data-elanous-sheet-edited="">{` · ${edits === 1 ? t('1 edit') : t('{n} edits', { n: edits })}`}</span>}
          </span>
          <span className="flex flex-wrap items-center gap-2">
            {header}
            {edits > 0 && (
              <button type="button" data-elanous-sheet-reset="" onClick={() => { setSheet(initial); setEdits(0); }} className="underline underline-offset-2">{t('Undo edits')}</button>
            )}
            <button type="button" data-elanous-sheet-copy="" onClick={() => void onCopy()} className="underline underline-offset-2">{copied ? t('Copied') : t('Copy')}</button>
            <a data-elanous-sheet-download="" href={downloadHref} download={downloadName} className="underline underline-offset-2">{t('Download CSV')}</a>
            <DownloadXlsx sheet={sheet} rows={rows} withTotals={!filtered} />
            {!big && (
              <button type="button" data-elanous-sheet-expand="" onClick={() => setExpanded(true)} className="underline underline-offset-2">{t('Expand')}</button>
            )}
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-2 border-b border-border px-2 py-1 text-xs">
          <input type="search" data-elanous-sheet-search="" value={query} onChange={(e) => setQuery(e.target.value)}
            placeholder={t('Search rows')} aria-label={t('Search rows')}
            className="h-8 min-w-32 flex-1 max-sm:min-w-20 rounded-sm border border-border bg-background px-1.5" />
          <select data-elanous-sheet-search-column="" aria-label={t('Search in')} value={queryColumn ?? ''}
            onChange={(e) => setQueryColumn(e.target.value === '' ? null : Number(e.target.value))}
            className="h-8 rounded-sm border border-border bg-background px-1">
            <option value="">{t('All columns')}</option>
            {sheet.columns.map((c, i) => <option key={i} value={i}>{c.name}</option>)}
          </select>
          {filtered && <span data-elanous-sheet-matches="" className="text-muted-foreground">{t('{shown} of {n} rows', { shown: order.length, n: sheet.rows.length })}</span>}
          {hasNumbers && (
            <select data-elanous-sheet-chart-column="" aria-label={t('Chart')} value={chartColumn ?? ''}
              onChange={(e) => setChartColumn(e.target.value === '' ? null : Number(e.target.value))}
              className="ml-auto h-8 rounded-sm border border-border bg-background px-1">
              <option value="">{t('No chart')}</option>
              {numberColumns.map((i) => <option key={i} value={i}>{t('Chart {column}', { column: sheet.columns[i]!.name })}</option>)}
            </select>
          )}
        </div>
        {chartColumn !== null && <SheetChart sheet={sheet} rows={rows} valueColumn={chartColumn} big={big} />}
        <WholeLines fill={big} onCopy={onCopyCells}>
          <table className="w-full border-separate border-spacing-0 text-sm max-sm:text-lg">
            <thead className="sticky top-0 z-[1] bg-muted">
              <tr>
                {sheet.columns.map((c, i) => (
                  <th key={i} scope="col" data-elanous-sheet-type={c.type} className={`h-8 whitespace-nowrap border-b border-border px-2 py-0 font-semibold max-sm:h-12 ${c.type === 'number' ? 'text-right' : 'text-left'}`}>
                    <button type="button" onClick={() => onSort(i)} className="inline-flex items-baseline gap-1" aria-label={t('Sort by {column}', { column: c.name })}>
                      {c.name}
                      {sort?.column === i && <span aria-hidden="true">{sort.direction === 'asc' ? '▲' : '▼'}</span>}
                    </button>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {shown.map((r, ri) => (
                <tr key={order[ri]} className="snap-start odd:bg-muted/20">
                  {r.map((value, ci) => {
                    const numeric = sheet.columns[ci]?.type === 'number';
                    return <td key={ci} className={`h-8 border-b border-border/50 px-2 py-0.5 max-sm:h-12 ${numeric ? 'whitespace-nowrap text-right tabular-nums' : ''}`}>{cell(order[ri]!, ci, value, seen(r, ci), numeric)}</td>;
                  })}
                </tr>
              ))}
            </tbody>
            {(sheet.totals || hasNumbers) && (
              <tfoot className="bg-muted/60 font-semibold">
                {sheet.totals ? (
                  <tr data-elanous-sheet-totals="" className="snap-start">
                    {sheet.totals.map((value, ci) => {
                      const numeric = sheet.columns[ci]?.type === 'number';
                      return (
                        <td key={ci} className={`h-8 px-2 py-0.5 max-sm:h-12 ${numeric ? 'whitespace-nowrap text-right tabular-nums' : ''}`}
                          {...(sheet.totalsMismatch[ci] ? { 'data-elanous-sheet-mismatch': '', title: t('The rows add up to {sum}', { sum: formatSum(sheet.sums[ci]!) }) } : {})}>
                          {cell(-1, ci, value, seen(sheet.totals!, ci, true), numeric, sheet.totalsMismatch[ci] && <span className="ml-1 text-destructive">≠ {formatSum(sheet.sums[ci]!)}</span>)}
                        </td>
                      );
                    })}
                  </tr>
                ) : (
                  <tr data-elanous-sheet-sum="" className="snap-start">
                    {sheet.columns.map((c, ci) => (
                      <td key={ci} className={`h-8 px-2 py-0.5 max-sm:h-12 ${c.type === 'number' ? 'whitespace-nowrap text-right tabular-nums' : ''}`}>
                        {ci === 0 && !addsUp(sheet, 0) ? t('Sum') : addsUp(sheet, ci) ? formatSum(sheet.sums[ci]!) : ''}
                      </td>
                    ))}
                  </tr>
                )}
              </tfoot>
            )}
          </table>
        </WholeLines>
        {((!big && rows.length > SHEET_PREVIEW_ROWS) || sheet.totals) && (
          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border px-2 py-1 text-xs text-muted-foreground">
            <span data-elanous-sheet-check="">{sheet.totals ? totalsCheckWords(sheet, mismatch, t) : ''}</span>
            {!big && rows.length > SHEET_PREVIEW_ROWS && (
              <button type="button" onClick={() => setAll(!all)} className="underline underline-offset-2">
                {all ? t('Show the first {n}', { n: SHEET_PREVIEW_ROWS }) : t('Show all {n} rows', { n: rows.length })}
              </button>
            )}
          </div>
        )}
      </>
    );
  };

  return (
    <div data-elanous-sheet="" data-elanous-sheet-name={sheet.name} className="my-2 overflow-hidden rounded-md border border-border bg-background text-xs not-prose">
      {expanded ? (
        <div data-elanous-sheet-in-panel="" className="flex items-center justify-between gap-2 px-2 py-1 text-xs text-muted-foreground">
          <span><span className="font-semibold text-foreground">{sheet.name}</span> {t('is open in the side panel.')}</span>
          <button type="button" onClick={() => setExpanded(false)} className="underline underline-offset-2">{t('Back to the chat')}</button>
        </div>
      ) : body(false)}
      <SidePanel open={expanded} onOpenChange={setExpanded}>
        <SheetContent side="right" data-elanous-sheet-panel=""
          className="gap-0 p-0 text-xs data-[side=right]:w-[min(72rem,96vw)] data-[side=right]:sm:max-w-none">
          <SheetTitle className="sr-only">{sheet.name}</SheetTitle>
          <div className="flex h-full min-h-0 flex-col pt-10">{expanded && body(true)}</div>
        </SheetContent>
      </SidePanel>
    </div>
  );
}
