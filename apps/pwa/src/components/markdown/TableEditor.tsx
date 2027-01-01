'use client';

// A Markdown table edited as a table. The cell in use is a text box of its own; every edit goes back into the document as the smallest change.
import { redo, undo } from '@codemirror/commands';
import type { EditorView } from '@codemirror/view';
import { memo, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { transformMarkdownTable } from '../../lib/design/markdown-table';
import { MarkdownView, type MarkdownPorts } from './MarkdownView';
import { cellShown, cellsOf, cellWritten, newColumn, newRow, setCell, withoutColumn, type LineEdit } from './markdown-rules';

export type TableSpot = (spot: 'first' | 'last') => void;
export interface TableEditorProps {
  readonly lines: readonly string[]; readonly fixed: boolean; readonly ports: MarkdownPorts; readonly words: (text: string) => string;
  readonly hold: (spot: TableSpot) => void;
  readonly change: (build: (lines: readonly string[]) => readonly LineEdit[], event: string) => void;
  readonly history: (step: (view: EditorView) => boolean) => void;
  readonly leave: (side: 'before' | 'after') => void;
}
interface At { readonly line: number; readonly column: number }

const textOf = (lines: readonly string[], at: At) => { const line = lines[at.line] ?? '', cell = cellsOf(line)[at.column]; return cell ? cellShown(line.slice(cell.from, cell.to)) : ''; };
const SIGNS = /[*_`~[\]!<\\#]|https?:|www\./u;
/** Most cells hold plain words; only the others go through the viewer. */
const CellText = memo(function CellText({ text, ports }: { text: string; ports: MarkdownPorts }) {
  if (!SIGNS.test(text)) return <>{text}</>;
  return <>{text.split('\n').map((line, i) => <MarkdownView key={i} markdown={line.replace(/^(\s*)([#>+-]|\d+[.)])(?=\s|$)/u, '$1\\$2')} {...ports} />)}</>;
}, (before, now) => before.text === now.text);

export function TableEditor({ lines, fixed, ports, words: t, hold, change, history, leave }: TableEditorProps) {
  const [at, setAt] = useState<At | null>(null);
  const [text, setText] = useState('');
  const [alignError, setAlignError] = useState(false);
  const align = () => {
    try {
      change((now) => {
        const source = now.join('\n');
        const formatted = transformMarkdownTable(source, 0, source.length, []).split('\n');
        return now.flatMap((line, i) => line === formatted[i] ? [] : [{ line: i, from: 0, to: line.length, text: formatted[i]! }]);
      }, 'input');
      setAlignError(false);
    } catch {
      setAlignError(true);
    }
  };
  const box = useRef<HTMLTextAreaElement>(null), composing = useRef(false), end = useRef(false);
  const heads = cellsOf(lines[0] ?? ''), columns = heads.length;
  const aligned = cellsOf(lines[1] ?? '').map((cell) => { const sign = lines[1]!.slice(cell.from, cell.to); return sign.endsWith(':') ? sign.startsWith(':') ? 'center' : 'right' : 'left'; }) as ('left' | 'center' | 'right')[];
  const body = lines.map((_one, i) => i).slice(2), rows = [0, ...body];
  const go = (next: At | null) => { end.current = true; composing.current = false; setAt(next); if (next) setText(textOf(lines, next)); };
  hold((spot) => go(spot === 'first' ? { line: 0, column: 0 } : { line: rows.at(-1)!, column: columns - 1 }));

  const cell = at ? textOf(lines, at) : '';
  // The document changed under the open cell (undo, a new version of the file): it shows what is there now.
  useEffect(() => { if (at && !composing.current && cellWritten(text) !== cellWritten(cell)) setText(cell); /* only the document decides */ }, [cell, at]); // eslint-disable-line react-hooks/exhaustive-deps
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    if (end.current) { end.current = false; el.focus({ preventScroll: true }); el.setSelectionRange(el.value.length, el.value.length); el.closest('td, th')?.scrollIntoView({ block: 'nearest', inline: 'nearest' }); }
    el.style.height = 'auto'; el.style.height = `${el.scrollHeight}px`;
  }, [at, text]);

  const put = (value: string) => { if (at) change((now) => { const edit = setCell(now, at.line, at.column, value); return edit ? [edit] : []; }, 'input.type'); };
  const addRow = (behind: number) => change((now) => { const row = newRow(now, behind); return [{ line: row.after, from: now[row.after]!.length, to: now[row.after]!.length, text: `\n${row.text}` }]; }, 'input');
  const step = (down: number, right: number) => {
    if (!at) return;
    const flat = rows.indexOf(at.line) * columns + at.column + right, row = down ? rows.indexOf(at.line) + down : Math.floor(flat / columns), column = down ? at.column : ((flat % columns) + columns) % columns;
    if (row < 0) { go(null); leave('before'); return; }
    if (row < rows.length) { go({ line: rows[row]!, column }); return; }
    if (right) { addRow(at.line); end.current = true; setAt({ line: Math.max(2, at.line + 1), column: 0 }); setText(''); return; }
    go(null); leave('after');
  };
  const keys = (event: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    const el = event.currentTarget, held = event.metaKey || event.ctrlKey, own = () => { event.preventDefault(); event.stopPropagation(); };
    if (held && event.key.toLowerCase() === 'z') { own(); history(event.shiftKey ? redo : undo); }
    else if (held && event.key.toLowerCase() === 'y') { own(); history(redo); }
    else if (event.key === 'Tab') { own(); step(0, event.shiftKey ? -1 : 1); }
    else if (event.key === 'Enter' && !event.shiftKey) { own(); step(1, 0); }
    else if (event.key === 'Escape') { own(); go(null); leave('after'); }
    else if (event.key === 'ArrowUp' && !el.value.slice(0, el.selectionStart).includes('\n')) { own(); step(-1, 0); }
    else if (event.key === 'ArrowDown' && !el.value.slice(el.selectionEnd).includes('\n')) { own(); step(1, 0); }
  };
  const dropRow = () => { if (!at || at.line < 2) return; const { line } = at; change((now) => [{ line: line - 1, from: now[line - 1]!.length, to: now[line - 1]!.length + 1 + now[line]!.length, text: '' }], 'delete'); go({ line: line < lines.length - 1 ? line : line > 2 ? line - 1 : 0, column: at.column }); };
  const button = 'inline-flex h-6 items-center rounded-md px-2 text-[11px] text-muted-foreground hover:bg-muted hover:text-foreground max-sm:h-12 max-sm:text-[13px]';

  const one = (line: number, column: number) => {
    const Tag = line === 0 ? 'th' : 'td', open = at?.line === line && at.column === column, shown = textOf(lines, { line, column });
    return <Tag key={column} style={{ textAlign: aligned[column] ?? 'left' }} className={`relative min-w-16 border border-border px-3 py-1 align-top ${line === 0 ? 'bg-muted/50 font-semibold' : 'font-normal'} ${open ? 'outline outline-2 -outline-offset-1 outline-primary' : ''}`}
      onMouseDown={(event) => { if (fixed || open || (event.target as Element).closest('a, button')) return; event.preventDefault(); go({ line, column }); }}>
      {open
        ? <textarea ref={box} rows={1} value={text} spellCheck={false} aria-label={t('Cell')} data-el="md-cell" className="block w-full min-w-32 resize-none overflow-hidden bg-transparent text-foreground outline-none" style={{ font: 'inherit', textAlign: 'inherit' }}
          onChange={(event) => { setText(event.target.value); if (!composing.current && !(event.nativeEvent as InputEvent).isComposing) put(event.target.value); }}
          onCompositionStart={() => { composing.current = true; }} onCompositionEnd={(event) => { composing.current = false; setText(event.currentTarget.value); put(event.currentTarget.value); }}
          onKeyDown={keys} onBlur={(event) => { if (composing.current) { composing.current = false; put(event.currentTarget.value); } if (!event.currentTarget.closest('[data-el="md-table"]')?.contains(event.relatedTarget as Node | null)) setAt(null); }} />
        : <div className="min-h-[1lh] whitespace-pre-wrap [&_p]:!my-0"><CellText text={shown} ports={ports} /></div>}
    </Tag>;
  };
  return <div data-el="md-table" className="py-2">
    <div className="overflow-x-auto pb-px"><table className="w-auto border-collapse text-[13px] leading-5 max-sm:text-base">
      <thead><tr>{heads.map((_head, column) => one(0, column))}</tr></thead>
      <tbody>{body.map((line) => <tr key={line}>{heads.map((_head, column) => one(line, column))}</tr>)}</tbody>
    </table></div>
    {!fixed && <div className="flex flex-wrap gap-1 pt-1">
      <button type="button" className={button} onClick={align}>{t('Align table')}</button>
      {alignError && <span role="alert">{t('This table cannot be aligned. Check that every row has the same number of cells.')}</span>}
    </div>}
    {at && !fixed && <div className="flex flex-wrap gap-1 pt-1" onMouseDown={(event) => event.preventDefault()}>
      <button type="button" className={button} onClick={() => { addRow(at.line); end.current = true; setAt({ line: Math.max(2, at.line + 1), column: at.column }); setText(''); }}>{t('Add a row')}</button>
      <button type="button" className={button} onClick={() => { change((now) => newColumn(now, at.column), 'input'); end.current = true; setAt({ line: at.line, column: at.column + 1 }); setText(''); }}>{t('Add a column')}</button>
      {at.line > 1 && <button type="button" className={button} onClick={dropRow}>{t('Delete this row')}</button>}
      {columns > 1 && <button type="button" className={button} onClick={() => { change((now) => withoutColumn(now, at.column), 'delete'); go({ line: at.line, column: Math.max(0, at.column - 1) }); }}>{t('Delete this column')}</button>}
    </div>}
  </div>;
}
