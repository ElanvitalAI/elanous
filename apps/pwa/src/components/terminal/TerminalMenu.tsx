'use client';

// TERMINAL-COPY-BY-HAND — the right-click menu of a terminal and the small line «복사했어요». A program that draws its own menu (els) keeps
// its right-click; ours comes when it drew none, and always with Shift (ghostty/terminal.ts decides).
import { useEffect, useRef, useState } from 'react';
import { useWords } from '@/lib/screen-words';
import { askWhereTo } from '@/lib/share-into';
import { selectionItem } from '@/lib/terminal-selection';
import { pasteClipboard } from './ghostty/clipboard';
import type { GhosttyTerminal } from './ghostty/terminal';

const LINE_MS = 2_200; // not-policy: long enough to look up from the text and read two words

export function TerminalMenu({ term }: { readonly term: GhosttyTerminal | null }) {
  const t = useWords();
  const [at, setAt] = useState<{ x: number; y: number; picked: string } | null>(null);
  const [line, setLine] = useState<{ words: string } | null>(null);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!term) return undefined;
    const menu = term.onMenu((point) => setAt(point && { ...point, picked: term.getSelection() }));
    const copied = term.onCopied(() => setLine({ words: 'Copied to the clipboard' }));
    return () => { menu.dispose(); copied.dispose(); setAt(null); setLine(null); };
  }, [term]);
  useEffect(() => {
    if (!line) return undefined;
    const timer = setTimeout(() => setLine(null), LINE_MS); // wait-reason: the line goes by itself
    return () => clearTimeout(timer);
  }, [line]);
  useEffect(() => {
    if (!at) return undefined;
    const away = (event: Event): void => { if (!box.current?.contains(event.target as Node)) setAt(null); };
    const gone = (): void => setAt(null);
    document.addEventListener('pointerdown', away, true);
    document.addEventListener('wheel', away, true);
    window.addEventListener('blur', gone);
    box.current?.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus();
    return () => { document.removeEventListener('pointerdown', away, true); document.removeEventListener('wheel', away, true); window.removeEventListener('blur', gone); };
  }, [at]);
  if (!term) return null;
  const run = (what: () => void): void => { setAt(null); term.focus(); what(); };
  const paste = async (): Promise<void> => { if (!term.textarea || !await pasteClipboard(term.textarea)) setLine({ words: 'Nothing was pasted. Press the paste key instead.' }); };
  const items: ReadonlyArray<readonly [el: string, words: string, on: boolean, what: () => void]> = at ? [
    ['copy', 'Copy', at.picked !== '', () => term.copyText(at.picked)],
    ...(term.options.disableStdin ? [] : [['paste', 'Paste', true, () => { void paste(); }] as const]),
    ['all', 'Select the whole screen', true, () => term.selectScreen()],
    ...(at.picked ? [['send', 'Send to a chat or a room…', true, () => { askWhereTo({ items: [selectionItem(t('Terminal'), at.picked)] }); }] as const] : []),
  ] : [];
  return (
    <>
      {at && (
        <div ref={box} role="menu" data-el="terminal.menu" aria-label={t('Terminal menu')}
          style={{ position: 'fixed', left: `min(${at.x}px, calc(100vw - 14rem))`, top: `min(${at.y}px, calc(100dvh - 9.5rem))` }}
          onContextMenu={(event) => event.preventDefault()}
          onKeyDown={(event) => {
            event.stopPropagation();
            if (event.key === 'Escape' || event.key === 'Tab') { event.preventDefault(); run(() => {}); return; }
            const step = event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0;
            if (!step) return;
            event.preventDefault();
            const all = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')];
            all[(all.indexOf(document.activeElement as HTMLButtonElement) + step + all.length) % all.length]?.focus();
          }}
          className="z-50 flex w-52 flex-col rounded-lg border border-border bg-popover p-1 text-sm text-popover-foreground shadow-md">
          {items.map(([el, words, on, what]) => (
            <button key={el} type="button" role="menuitem" data-el={`terminal.menu.${el}`} disabled={!on} onClick={() => run(what)}
              className="flex h-8 items-center rounded px-2 text-left outline-none hover:bg-muted focus-visible:bg-muted disabled:text-muted-foreground disabled:opacity-60 disabled:hover:bg-transparent">{t(words)}</button>
          ))}
        </div>
      )}
      {line && <div role="status" data-el="terminal.copied" className="pointer-events-none absolute right-3 top-3 z-10 flex h-8 items-center rounded-lg border border-border bg-popover px-3 text-sm font-medium text-popover-foreground shadow-md">{t(line.words)}</div>}
    </>
  );
}
