'use client';

// DESKTOP-CHAT-RICH-WIDGETS — a table the turn produced (a ```csv / ```tsv block in the answer, or a CSV/TSV file a tool
// returned) shows as a sheet in the chat: scrollable, column types, the totals row (checked against the rows) or a Sum row,
// sort by a column, Copy (pastes into Excel/Sheets as cells), Download CSV (opens in Excel). Product text is English.

import { useMemo, useState } from 'react';
import {
  formatSum, SHEET_PREVIEW_ROWS, sheetFromText, sheetToCsv, sheetToTsv, sortRows, type Sheet, type SheetSource,
} from '@/lib/rich-widgets';

const TYPE_MARK: Record<string, string> = { number: '#', date: 'date', text: 'abc' };

export function SheetWidget({ text, source, name }: { text: string; source: SheetSource; name?: string }) {
  const sheet = useMemo(() => sheetFromText(text, source, name), [text, source, name]);
  if (!sheet) return <pre>{text}</pre>;
  return <SheetView sheet={sheet} />;
}

export function SheetView({ sheet }: { sheet: Sheet }) {
  const [sort, setSort] = useState<{ column: number; direction: 'asc' | 'desc' } | null>(null);
  const [all, setAll] = useState(false);
  const [copied, setCopied] = useState(false);
  const rows = useMemo(() => (sort ? sortRows(sheet, sort.column, sort.direction) : sheet.rows), [sheet, sort]);
  const shown = all ? rows : rows.slice(0, SHEET_PREVIEW_ROWS);
  const hasNumbers = sheet.columns.some((c) => c.type === 'number');
  const mismatch = sheet.totalsMismatch.some(Boolean);
  const downloadHref = `data:text/csv;charset=utf-8,${encodeURIComponent(sheetToCsv(sheet, rows))}`;
  const downloadName = sheet.name.replace(/\.(tsv|csv)$/i, '') + '.csv';

  const onSort = (column: number) => setSort((prev) =>
    prev?.column === column ? { column, direction: prev.direction === 'asc' ? 'desc' : 'asc' } : { column, direction: 'asc' });
  const onCopy = async () => {
    try { await navigator.clipboard?.writeText(sheetToTsv(sheet, rows)); setCopied(true); setTimeout(() => setCopied(false), 1500); } catch { /* no clipboard */ }
  };

  return (
    <div data-elanous-sheet="" data-elanous-sheet-name={sheet.name} className="my-2 overflow-hidden rounded-md border border-border bg-background text-xs not-prose">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-muted/60 px-2 py-1 text-[11px] text-muted-foreground">
        <span>
          <span className="font-semibold text-foreground">{sheet.name}</span>
          {` · ${sheet.rows.length} ${sheet.rows.length === 1 ? 'row' : 'rows'} · ${sheet.columns.length} columns`}
          {sheet.truncated && ' · cut to the first rows'}
        </span>
        <span className="flex gap-2">
          <button type="button" data-elanous-sheet-copy="" onClick={() => void onCopy()} className="underline underline-offset-2">{copied ? 'Copied' : 'Copy'}</button>
          <a data-elanous-sheet-download="" href={downloadHref} download={downloadName} className="underline underline-offset-2">Download CSV</a>
        </span>
      </div>
      <div className="max-h-80 overflow-auto">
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
              <tr key={ri} className="odd:bg-muted/20">
                {r.map((cell, ci) => (
                  <td key={ci} className={`border-b border-border/50 px-2 py-0.5 ${sheet.columns[ci]?.type === 'number' ? 'text-right tabular-nums' : ''}`}>{cell}</td>
                ))}
              </tr>
            ))}
          </tbody>
          {(sheet.totals || hasNumbers) && (
            <tfoot className="bg-muted/60 font-semibold">
              {sheet.totals ? (
                <tr data-elanous-sheet-totals="">
                  {sheet.totals.map((cell, ci) => (
                    <td key={ci} className={`px-2 py-1 ${sheet.columns[ci]?.type === 'number' ? 'text-right tabular-nums' : ''}`}
                      {...(sheet.totalsMismatch[ci] ? { 'data-elanous-sheet-mismatch': '', title: `The rows add up to ${formatSum(sheet.sums[ci]!)}` } : {})}>
                      {cell}{sheet.totalsMismatch[ci] && <span className="ml-1 text-destructive">≠ {formatSum(sheet.sums[ci]!)}</span>}
                    </td>
                  ))}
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
      {(rows.length > SHEET_PREVIEW_ROWS || sheet.totals) && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border px-2 py-1 text-[11px] text-muted-foreground">
          <span data-elanous-sheet-check="">{sheet.totals ? (mismatch ? 'The totals row does not match the rows.' : 'The totals row matches the rows.') : ''}</span>
          {rows.length > SHEET_PREVIEW_ROWS && (
            <button type="button" onClick={() => setAll(!all)} className="underline underline-offset-2">
              {all ? `Show the first ${SHEET_PREVIEW_ROWS}` : `Show all ${rows.length} rows`}
            </button>
          )}
        </div>
      )}
    </div>
  );
}
