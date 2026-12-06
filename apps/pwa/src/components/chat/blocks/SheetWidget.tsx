'use client';

// DESKTOP-CHAT-RICH-WIDGETS — a table the turn produced (a ```csv / ```tsv block in the answer, or a CSV/TSV file a tool
// returned) shows as a sheet in the chat: scrollable, column types, the totals row (checked against the rows) or a Sum row,
// sort by a column, Copy (pastes into Excel/Sheets as cells), Download CSV (opens in Excel). Product text is English.
// Round 2 (대표 12-06 «decide inside the chat · click only for what needs high resolution»): search (all columns or one),
// edit a cell (the totals check re-runs at once), a number column → chart, and «Expand» — the same view, same state,
// in the side panel. One renderer for web and desktop.

import { useMemo, useState, type KeyboardEvent, type ReactNode } from 'react';
import {
  editSheet, filterOrder, formatSum, SHEET_MAX_COLUMNS, SHEET_MAX_ROWS, SHEET_PREVIEW_ROWS, sheetFromText, sheetToCsv, sheetToTsv, sortOrder,
  type Sheet, type SheetSource,
} from '@/lib/rich-widgets';
import { Sheet as SidePanel, SheetContent, SheetTitle } from '@/components/ui/sheet';
import { SheetChart } from './SheetChart';
import { DownloadXlsx } from './DownloadXlsx';

/** The check line: does not match · nothing to check · matches — and names the columns it could not check. */
export function totalsCheckWords(sheet: Sheet, mismatch: boolean): string {
  const head = mismatch ? 'The totals row does not match the rows.'
    : sheet.totalsChecked === 0 ? 'The totals row has no numbers to check.' : 'The totals row matches the rows.';
  const skipped = sheet.totalsUnchecked.map((i) => sheet.columns[i]?.name ?? '').filter(Boolean);
  return skipped.length ? `${head} Not checked: ${skipped.join(', ')}.` : head;
}

const TYPE_MARK: Record<string, string> = { number: '#', date: 'date', text: 'abc' };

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
  const mismatch = sheet.totalsMismatch.some(Boolean);
  const filtered = order.length !== sheet.rows.length;
  // A filtered export carries only the rows shown — the table's totals row (which counts every row) is left out.
  const downloadHref = `data:text/csv;charset=utf-8,${encodeURIComponent(sheetToCsv(sheet, rows, !filtered))}`;
  const downloadName = sheet.name.replace(/\.(tsv|csv|xlsx|xls)$/i, '') + (filtered ? ' (filtered).csv' : '.csv');

  const onSort = (column: number) => setSort((prev) =>
    prev?.column === column ? { column, direction: prev.direction === 'asc' ? 'desc' : 'asc' } : { column, direction: 'asc' });
  const onCopy = async () => {
    try { await navigator.clipboard?.writeText(sheetToTsv(sheet, rows, !filtered)); setCopied(true); setTimeout(() => setCopied(false), 1500); } catch { /* no clipboard */ }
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
  const cell = (row: number, column: number, value: string, numeric: boolean, extra?: ReactNode) => {
    const isEditing = editing?.row === row && editing.column === column;
    return isEditing ? (
      <input autoFocus aria-label={`Edit ${sheet.columns[column]?.name ?? 'cell'}`} data-elanous-sheet-editor=""
        value={editing.value} onChange={(e) => setEditing({ row, column, value: e.target.value })} onBlur={commit} onKeyDown={onEditKey}
        className={`w-full min-w-16 rounded-sm border border-ring bg-background px-1 ${numeric ? 'text-right' : ''}`} />
    ) : (
      <span role="button" tabIndex={0} data-elanous-sheet-cell={`${row}:${column}`} title="Double-click to edit"
        onDoubleClick={() => setEditing({ row, column, value })}
        onKeyDown={(e) => { if (e.key === 'Enter' || e.key === 'F2') { e.preventDefault(); setEditing({ row, column, value }); } }}
        className="block min-h-4 cursor-text">{value}{extra}</span>
    );
  };

  const body = (big: boolean) => {
    const shown = all || big ? rows : rows.slice(0, SHEET_PREVIEW_ROWS);
    return (
      <>
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-muted/60 px-2 py-1 text-[11px] text-muted-foreground">
          <span>
            <span className="font-semibold text-foreground">{sheet.name}</span>
            {` · ${sheet.rows.length} ${sheet.rows.length === 1 ? 'row' : 'rows'} · ${sheet.columns.length} columns`}
            {sheet.truncated && ` · cut to fit (first ${SHEET_MAX_ROWS} rows · ${SHEET_MAX_COLUMNS} columns)`}
            {edits > 0 && <span data-elanous-sheet-edited="">{` · ${edits} ${edits === 1 ? 'edit' : 'edits'}`}</span>}
          </span>
          <span className="flex flex-wrap items-center gap-2">
            {header}
            {edits > 0 && (
              <button type="button" data-elanous-sheet-reset="" onClick={() => { setSheet(initial); setEdits(0); }} className="underline underline-offset-2">Undo edits</button>
            )}
            <button type="button" data-elanous-sheet-copy="" onClick={() => void onCopy()} className="underline underline-offset-2">{copied ? 'Copied' : 'Copy'}</button>
            <a data-elanous-sheet-download="" href={downloadHref} download={downloadName} className="underline underline-offset-2">Download CSV</a>
            <DownloadXlsx sheet={sheet} rows={rows} withTotals={!filtered} />
            {!big && (
              <button type="button" data-elanous-sheet-expand="" onClick={() => setExpanded(true)} className="underline underline-offset-2">Expand</button>
            )}
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-2 border-b border-border px-2 py-1 text-[11px]">
          <input type="search" data-elanous-sheet-search="" value={query} onChange={(e) => setQuery(e.target.value)}
            placeholder="Search rows" aria-label="Search rows"
            className="h-6 min-w-32 flex-1 rounded-sm border border-border bg-background px-1.5" />
          <select data-elanous-sheet-search-column="" aria-label="Search in" value={queryColumn ?? ''}
            onChange={(e) => setQueryColumn(e.target.value === '' ? null : Number(e.target.value))}
            className="h-6 rounded-sm border border-border bg-background px-1">
            <option value="">All columns</option>
            {sheet.columns.map((c, i) => <option key={i} value={i}>{c.name}</option>)}
          </select>
          {filtered && <span data-elanous-sheet-matches="" className="text-muted-foreground">{`${order.length} of ${sheet.rows.length} rows`}</span>}
          {hasNumbers && (
            <select data-elanous-sheet-chart-column="" aria-label="Chart" value={chartColumn ?? ''}
              onChange={(e) => setChartColumn(e.target.value === '' ? null : Number(e.target.value))}
              className="ml-auto h-6 rounded-sm border border-border bg-background px-1">
              <option value="">No chart</option>
              {numberColumns.map((i) => <option key={i} value={i}>{`Chart ${sheet.columns[i]!.name}`}</option>)}
            </select>
          )}
        </div>
        {chartColumn !== null && <SheetChart sheet={sheet} rows={rows} valueColumn={chartColumn} big={big} />}
        <div className={big ? 'min-h-0 flex-1 overflow-auto' : 'max-h-80 overflow-auto'}>
          <table className="w-full border-collapse">
            <thead className="sticky top-0 bg-muted">
              <tr>
                {sheet.columns.map((c, i) => (
                  <th key={i} scope="col" data-elanous-sheet-type={c.type} className={`border-b border-border px-2 py-1 font-semibold ${c.type === 'number' ? 'text-right' : 'text-left'}`}>
                    <button type="button" onClick={() => onSort(i)} className="inline-flex items-baseline gap-1" aria-label={`Sort by ${c.name}`}>
                      {c.name}
                      <span className="text-[10px] font-normal text-muted-foreground">{TYPE_MARK[c.type]}</span>
                      {sort?.column === i && <span aria-hidden="true">{sort.direction === 'asc' ? '▲' : '▼'}</span>}
                    </button>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {shown.map((r, ri) => (
                <tr key={order[ri]} className="odd:bg-muted/20">
                  {r.map((value, ci) => {
                    const numeric = sheet.columns[ci]?.type === 'number';
                    return <td key={ci} className={`border-b border-border/50 px-2 py-0.5 ${numeric ? 'text-right tabular-nums' : ''}`}>{cell(order[ri]!, ci, value, numeric)}</td>;
                  })}
                </tr>
              ))}
            </tbody>
            {(sheet.totals || hasNumbers) && (
              <tfoot className="bg-muted/60 font-semibold">
                {sheet.totals ? (
                  <tr data-elanous-sheet-totals="">
                    {sheet.totals.map((value, ci) => {
                      const numeric = sheet.columns[ci]?.type === 'number';
                      return (
                        <td key={ci} className={`px-2 py-1 ${numeric ? 'text-right tabular-nums' : ''}`}
                          {...(sheet.totalsMismatch[ci] ? { 'data-elanous-sheet-mismatch': '', title: `The rows add up to ${formatSum(sheet.sums[ci]!)}` } : {})}>
                          {cell(-1, ci, value, numeric, sheet.totalsMismatch[ci] && <span className="ml-1 text-destructive">≠ {formatSum(sheet.sums[ci]!)}</span>)}
                        </td>
                      );
                    })}
                  </tr>
                ) : (
                  <tr data-elanous-sheet-sum="">
                    {sheet.columns.map((c, ci) => (
                      <td key={ci} className={`px-2 py-1 ${c.type === 'number' ? 'text-right tabular-nums' : ''}`}>
                        {ci === 0 && c.type !== 'number' ? 'Sum' : sheet.sums[ci] !== null ? formatSum(sheet.sums[ci]!) : ''}
                      </td>
                    ))}
                  </tr>
                )}
              </tfoot>
            )}
          </table>
        </div>
        {((!big && rows.length > SHEET_PREVIEW_ROWS) || sheet.totals) && (
          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border px-2 py-1 text-[11px] text-muted-foreground">
            <span data-elanous-sheet-check="">{sheet.totals ? totalsCheckWords(sheet, mismatch) : ''}</span>
            {!big && rows.length > SHEET_PREVIEW_ROWS && (
              <button type="button" onClick={() => setAll(!all)} className="underline underline-offset-2">
                {all ? `Show the first ${SHEET_PREVIEW_ROWS}` : `Show all ${rows.length} rows`}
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
        <div data-elanous-sheet-in-panel="" className="flex items-center justify-between gap-2 px-2 py-1 text-[11px] text-muted-foreground">
          <span><span className="font-semibold text-foreground">{sheet.name}</span> is open in the side panel.</span>
          <button type="button" onClick={() => setExpanded(false)} className="underline underline-offset-2">Back to the chat</button>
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
