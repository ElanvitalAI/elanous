'use client';

// The facts on top of a document (front matter) as small fields. Only the value that was edited changes in the file.
import { redo, undo } from '@codemirror/commands';
import { useLayoutEffect, useRef, useState } from 'react';
import { factsOf, setFact } from './markdown-rules';
import type { TableEditorProps } from './TableEditor';

export function FactsEditor({ lines, fixed, words: t, hold, change, history, leave }: Omit<TableEditorProps, 'ports'>) {
  const box = useRef<HTMLDivElement>(null), composing = useRef(false);
  const [at, setAt] = useState<{ line: number; text: string } | null>(null);
  const facts = factsOf(lines) ?? [];
  const go = (index: number) => { const field = box.current?.querySelectorAll('input')[index]; field?.focus(); field?.setSelectionRange(field.value.length, field.value.length); return !!field; };
  hold((spot) => { go(spot === 'first' ? 0 : facts.length - 1); });
  const open = facts.find((one) => one.line === at?.line);
  // The document changed under the open field (undo): it shows what is there now.
  useLayoutEffect(() => { if (at && open && !composing.current && open.shown.trim() !== at.text.trim()) setAt({ line: at.line, text: open.shown }); }, [open?.shown]); // eslint-disable-line react-hooks/exhaustive-deps
  const put = (line: number, text: string) => change((now) => { const edit = setFact(now, line, text); return edit ? [edit] : []; }, 'input.type');
  return <div ref={box} data-el="md-facts" className="grid grid-cols-[minmax(64px,max-content)_1fr] items-center gap-x-3 rounded-lg bg-muted/60 px-3 py-2 text-[13px] max-sm:text-base">
    {facts.map((fact, index) => <label key={fact.line} className="contents">
      <span className="max-w-40 truncate text-xs text-muted-foreground max-sm:text-sm" title={fact.name}>{fact.name}</span>
      <input data-el="md-fact" value={at?.line === fact.line ? at.text : fact.shown} readOnly={fixed} spellCheck={false} placeholder={t('Empty')} className="h-7 w-full min-w-0 rounded-md border-0 bg-transparent px-1 text-foreground outline-none focus:bg-background max-sm:h-12" style={{ font: 'inherit', minHeight: 0, boxShadow: 'none' }}
        onFocus={() => setAt({ line: fact.line, text: fact.shown })} onBlur={(event) => { if (composing.current) { composing.current = false; put(fact.line, event.target.value); } setAt(null); }}
        onChange={(event) => { setAt({ line: fact.line, text: event.target.value }); if (!composing.current && !(event.nativeEvent as InputEvent).isComposing) put(fact.line, event.target.value); }}
        onCompositionStart={() => { composing.current = true; }} onCompositionEnd={(event) => { composing.current = false; setAt({ line: fact.line, text: event.currentTarget.value }); put(fact.line, event.currentTarget.value); }}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing || event.keyCode === 229) return;
          const held = event.metaKey || event.ctrlKey, key = event.key.toLowerCase(), own = () => { event.preventDefault(); event.stopPropagation(); };
          if (held && (key === 'z' || key === 'y')) { own(); history(event.shiftKey || key === 'y' ? redo : undo); }
          else if (event.key === 'ArrowUp') { own(); if (index > 0) go(index - 1); }
          else if (event.key === 'Escape') { own(); leave('after'); }
          else if (event.key === 'ArrowDown' || event.key === 'Enter') { own(); if (!go(index + 1)) leave('after'); }
        }} />
    </label>)}
  </div>;
}
