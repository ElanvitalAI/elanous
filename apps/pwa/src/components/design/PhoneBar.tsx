'use client';

// DESIGN-ON-A-PHONE — one row under the board: add, layers, change, say; copy and delete come when something is chosen. What it opens stands under the board, not over it.
import { useState, type ReactNode } from 'react';
import { Copy, Layers, MessageSquare, Plus, SlidersHorizontal, Trash2 } from 'lucide-react';
import { useWords } from '@/lib/screen-words';

export type Sheet = 'layers' | 'values' | 'say' | 'check' | 'notes';
export function PhoneBar({ sheet, onSheet, making, onCopy, onRemove }: {
  readonly sheet: Sheet | null; readonly onSheet: (sheet: Sheet | null) => void;
  /** The tools that put something new on the board. */
  readonly making: ReactNode;
  readonly onCopy?: () => void; readonly onRemove?: () => void;
}) {
  const t = useWords(), [adding, setAdding] = useState(false), sign = 'h-5 w-5';
  const one = (el: string, label: string, mark: ReactNode, on: boolean | undefined, act: () => void): ReactNode => (
    <button type="button" data-el={`design.studio.bar.${el}`} aria-pressed={on} onClick={act} className={`flex min-w-0 flex-1 flex-col items-center gap-0.5 rounded-md py-1 text-[11px] ${on ? 'bg-accent font-medium' : 'text-muted-foreground'}`}>{mark}<span className="max-w-full truncate">{t(label)}</span></button>
  );
  const open = (which: Sheet, el: string, label: string, mark: ReactNode): ReactNode => one(el, label, mark, sheet === which, () => { setAdding(false); onSheet(sheet === which ? null : which); });
  return (
    <div data-el="design.studio.bar" className="border-t border-border bg-background">
      {adding && <div data-el="design.studio.bar.tools" className="flex items-center justify-around border-b border-border px-1 py-0.5" onClick={() => setAdding(false)}>{making}</div>}
      <div className="flex items-stretch gap-0.5 px-1 py-0.5">
        {one('add', 'Add', <Plus className={sign} />, adding, () => { onSheet(null); setAdding(!adding); })}
        {open('layers', 'layers', 'Layers', <Layers className={sign} />)}
        {open('values', 'values', 'Change', <SlidersHorizontal className={sign} />)}
        {open('say', 'say', 'Say it', <MessageSquare className={sign} />)}
        {onCopy && one('copy', 'Duplicate', <Copy className={sign} />, undefined, onCopy)}
        {onRemove && one('remove', 'Delete', <Trash2 className={sign} />, undefined, onRemove)}
      </div>
    </div>
  );
}
