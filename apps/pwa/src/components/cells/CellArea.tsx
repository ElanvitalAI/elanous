'use client';

import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { AppWindow, Columns2, ExternalLink, FolderTree, Globe, Maximize2, MessageSquare, Minimize2, Rows2, SquareTerminal, X } from 'lucide-react';
import { STATUS_COLOR } from '@/lib/desktop-home';
import { useWords } from '@/lib/screen-words';
import { stripItemRects, type CellLayout, type CellRect, type CellSpec, type CellStatusView, type DesktopCellLayoutPolicy, type TerminalSplitDivider } from '@/lib/cell-layout';
import { askWhereTo } from '@/lib/share-into';
import type { TerminalViewAsk } from '@/lib/term-focus';
import { selectionItem, terminalSelection } from '@/lib/terminal-selection';
import { nativeLine } from './cell-native';
import { dragStyle, noDragStyle } from '@/components/shell/WindowTitleLine';

export interface CellAreaProps {
  readonly cells: readonly CellSpec[];
  readonly chatSpace?: boolean;
  readonly focusId: string | null;
  readonly layout: CellLayout | null;
  readonly policy: DesktopCellLayoutPolicy;
  /** The centre's size (px) — the stand-in for the focus slot before the first layout. */
  readonly box: { readonly w: number; readonly h: number };
  readonly label: (cell: CellSpec) => string;
  readonly renderBody: (cell: CellSpec) => ReactNode;
  readonly onFocus: (id: string) => void;
  readonly onClose: (id: string) => void;
  readonly onSplit?: ((direction: 'right' | 'down', id: string) => void) | undefined;
  /** This cell is the whole page (the browser from the menu): no frame and no header of a cell. */
  readonly bareId?: string | undefined;
  /** The terminal's own view: fill the window (or go back) and the text size. `big`: the terminal that fills it now. */
  readonly terminalView?: { readonly big: string | null; readonly ask: (terminalId: string, what: TerminalViewAsk) => void } | undefined;
  /** The cell's status word (terminal cells; null = not read yet / not a terminal). */
  readonly status?: (cell: CellSpec) => CellStatusView | null;
  readonly terminalDividers?: readonly TerminalSplitDivider[];
  readonly onTerminalDivider?: (path: string, ratio: number) => void;
  /** What the window's top row held, kept in the headers of the top corner cells so that no row stands above them. */
  readonly titleLine?: { readonly full: boolean; readonly inset: number } | undefined;
  readonly corners?: { readonly left: ReactNode; readonly middle: ReactNode; readonly right: ReactNode };
}

/**
 * The cells, each placed absolutely from the layout under the same key in every role (focus · dual · grid · strip mini ·
 * strip row · tab · absent), so a move never remounts what runs inside. A strip cell is drawn at the focus slot's size,
 * scaled down, its bottom (the latest lines) in view; a click on it gives it the focus.
 */
export function CellArea({ cells, chatSpace = false, focusId, layout, policy, box, label, renderBody, onFocus, onClose, onSplit, terminalView, status, terminalDividers = [], onTerminalDivider, corners, titleLine, bareId }: CellAreaProps) {
  const t = useWords();
  const splitWords = { right: t('Split right'), down: t('Split down') };
  /** Right-click on a cell's header, or on text selected in its terminal: at the pointer. `picked` = the text as it stood then. */
  const [menu, setMenu] = useState<{ id: string; x: number; y: number; picked: string } | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const menuCell = menu ? cells.find((cell) => cell.id === menu.id) : undefined;
  // A click inside a terminal can be near the window's edge: the menu is moved back in once its size is known.
  useLayoutEffect(() => {
    const box = menuRef.current?.getBoundingClientRect?.();
    if (!menu || !box) return;
    const x = Math.max(0, Math.min(menu.x, window.innerWidth - box.width)), y = Math.max(0, Math.min(menu.y, (window.innerHeight || Infinity) - box.height));
    if (x !== menu.x || y !== menu.y) setMenu({ ...menu, x, y });
  }, [menu]);
  useEffect(() => {
    if (!menu) return;
    menuRef.current?.querySelector('button')?.focus();
    const away = (event: Event): void => { if (!menuRef.current?.contains(event.target as Node)) setMenu(null); };
    const escape = (event: KeyboardEvent): void => { if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); setMenu(null); } };
    const leave = (): void => setMenu(null);
    window.addEventListener('pointerdown', away, true);
    window.addEventListener('keydown', escape, true);
    window.addEventListener('blur', leave);
    return () => {
      window.removeEventListener('pointerdown', away, true);
      window.removeEventListener('keydown', escape, true);
      window.removeEventListener('blur', leave);
    };
  }, [menu]);
  const dragRef = useRef<{ divider: TerminalSplitDivider; area: DOMRect } | null>(null);
  const slotById = new Map((layout?.slots ?? []).map((s) => [s.id, s]));
  const stripById = new Map((layout ? stripItemRects(policy, layout) : []).map((s) => [s.id, s]));
  const focusSlot = layout?.slots.find((s) => s.role === 'focus' || s.role === 'dual-right') ?? null;
  const full = { w: focusSlot?.w ?? box.w, h: focusSlot?.h ?? box.h };
  // A cell's header = one strip row: a folded cell shows exactly its header.
  const header = policy.strip.rowHeightPx;
  const top = corners && layout?.slots.length ? Math.min(...layout.slots.map((s) => s.y)) : null;
  const upper = top === null ? [] : layout!.slots.filter((s) => s.y === top).sort((a, b) => a.x - b.x);
  const firstId = upper[0]?.id, lastId = upper.at(-1)?.id;
  return (
    <>
      {cells.map((cell) => {
        const slot = slotById.get(cell.id);
        const item = stripById.get(cell.id);
        const rect: CellRect | null = slot ?? item ?? null;
        const focused = focusId === cell.id;
        const scaled = !slot && !!item; // strip: the cell at the focus slot's size, scaled down, its bottom in view
        const bare = bareId === cell.id;
        const bodyH = rect ? Math.max(0, rect.h - (bare ? 0 : header)) : 0;
        const scale = scaled && full.w > 0 ? rect!.w / full.w : 1;
        return (
          <section
            key={cell.id}
            aria-label={`${label(cell)} cell`}
            data-cell={cell.id}
            data-cell-kind={cell.kind}
            data-cell-session={cell.terminalId}
            data-terminal-pane-id={cell.kind === 'terminal' ? cell.terminalId : undefined}
            data-cell-role={slot ? slot.role : item ? `strip-${item.mode}` : 'absent'}
            data-cell-focused={focused ? 'true' : undefined}
            data-cell-attention={cell.attention ? 'true' : undefined}
            onPointerDownCapture={() => { if (!focused && slot) onFocus(cell.id); }}
            onClick={scaled ? () => onFocus(cell.id) : undefined}
            style={chatSpace ? { position: 'absolute', inset: 0 } : rect ? { position: 'absolute', left: rect.x, top: rect.y, width: rect.w, height: rect.h } : { position: 'absolute', left: 0, top: 0, width: full.w, height: full.h, visibility: 'hidden', pointerEvents: 'none' }}
            className={`group flex min-h-0 min-w-0 flex-col ${chatSpace || bare || (titleLine && upper.some((s) => s.id === cell.id)) || (terminalDividers.length > 0 && !!slot) ? '' : 'p-0.5'}`}
          >
            <div className={`flex min-h-0 flex-1 flex-col overflow-hidden ${chatSpace || bare || (titleLine && upper.some((s) => s.id === cell.id)) ? '' : 'rounded-sm border'} ${focused ? 'border-primary/70' : cell.attention ? 'border-amber-500' : 'border-border'}`}>
              <div
                hidden={chatSpace || bare}
                data-window-title-line={titleLine && upper.some((s) => s.id === cell.id) ? '' : undefined}
                className={`shrink-0 ${chatSpace || bare ? 'hidden' : 'flex'} items-center gap-1.5 border-b border-border px-2 text-xs ${cell.attention ? "bg-amber-500/15" : "bg-muted/40"}`}
                style={{ height: titleLine && upper.some((s) => s.id === cell.id) ? header : header - 2, ...(titleLine && upper.some((s) => s.id === cell.id) ? { ...dragStyle, ...(cell.id === firstId && !titleLine.full ? { paddingLeft: Math.max(titleLine.inset, 8) } : {}) } : {}) }}
                onClick={scaled ? () => onFocus(cell.id) : undefined}
                onContextMenu={(event) => { event.preventDefault(); setMenu({ id: cell.id, x: event.clientX, y: event.clientY, picked: cell.kind === 'terminal' ? terminalSelection(event.currentTarget?.closest('[data-cell]')) : '' }); }}
                role={scaled ? 'button' : undefined}
                title={scaled ? t('Show {name}', { name: label(cell) }) : undefined}
              >
                {titleLine && cell.id === firstId && !titleLine.full && <span data-titlebar-inset={titleLine.inset} style={{ position: 'absolute', left: 0, top: 0, width: titleLine.inset, height: header, pointerEvents: 'none' }} />}
                {corners && cell.id === firstId && corners.left}
                {cell.kind === 'chat' ? <MessageSquare className="h-3.5 w-3.5 text-muted-foreground" aria-hidden="true" />
                  : cell.kind === 'browser' ? <Globe className="h-3.5 w-3.5 text-muted-foreground" aria-hidden="true" />
                  : cell.kind === 'files' ? <FolderTree className="h-3.5 w-3.5 text-muted-foreground" aria-hidden="true" />
                  : cell.kind === 'screen' ? <AppWindow className="h-3.5 w-3.5 text-muted-foreground" aria-hidden="true" />
                  : <SquareTerminal className="h-3.5 w-3.5 text-muted-foreground" aria-hidden="true" />}
                {cell.attention && <span aria-label={t('Needs you')} data-cell-needs-you className="shrink-0 font-semibold text-amber-600">⚠</span>}
                <span className="truncate font-medium text-foreground">{label(cell)}</span>
                {(() => {
                  const view = status?.(cell);
                  if (!view) return null;
                  return (
                    <span data-cell-status={view.dot} title={view.reason ? `${t(view.label)} · ${t(view.reason)}` : t(view.label)} className="flex shrink-0 items-center gap-1 text-muted-foreground">
                      <span aria-hidden="true" className="inline-block h-1.5 w-1.5 rounded-full" style={{ background: STATUS_COLOR[view.dot] }} />
                      {t(view.label)}
                    </span>
                  );
                })()}
                <span className="flex-1" />
                {corners && cell.id === lastId && corners.middle}
                {!scaled && cell.kind === 'browser' && (
                  <button type="button" style={noDragStyle} onClick={(e) => { e.stopPropagation(); nativeLine('popout'); }} title={t('Pop the browser out into its own window (⇧⌘O)')} aria-label={t('Pop out')}
                    className="inline-flex h-5 w-5 items-center justify-center rounded hover:bg-muted">
                    <ExternalLink className="h-3.5 w-3.5" />
                  </button>
                )}
                {!scaled && terminalView && cell.kind === 'terminal' && cell.terminalId && (() => {
                  const words = t(terminalView.big ? 'Back to the normal size (⌘⇧F)' : 'Only the terminal, large (⌘⇧F)');
                  return (
                    <button data-el="desktop.cell.big" aria-pressed={terminalView.big !== null} style={noDragStyle} type="button" onClick={(e) => { e.stopPropagation(); terminalView.ask(terminalView.big ?? cell.terminalId!, 'big'); }} title={words} aria-label={words}
                      className="inline-flex h-5 w-5 items-center justify-center rounded text-muted-foreground hover:bg-muted hover:text-foreground">
                      {terminalView.big ? <Minimize2 className="h-3.5 w-3.5" /> : <Maximize2 className="h-3.5 w-3.5" />}
                    </button>
                  );
                })()}
                {!scaled && onSplit && cell.kind === 'terminal' && (['right', 'down'] as const).map((direction) => {
                  const words = splitWords[direction];
                  return (
                    <button key={direction} style={noDragStyle} type="button" onClick={(e) => { e.stopPropagation(); onSplit(direction, cell.id); }} title={words} aria-label={words}
                      className="inline-flex h-5 w-5 items-center justify-center rounded text-muted-foreground hover:bg-muted hover:text-foreground">
                      {direction === 'right' ? <Columns2 className="h-3.5 w-3.5" /> : <Rows2 className="h-3.5 w-3.5" />}
                    </button>
                  );
                })}
                <button type="button" style={noDragStyle} onClick={(e) => { e.stopPropagation(); onClose(cell.id); }} title={t(cell.kind === 'chat' ? 'Close the chat cell (the conversation stays)' : 'Close cell (⌘W)')} aria-label={t('Close cell')}
                  className="inline-flex h-5 w-5 items-center justify-center rounded text-muted-foreground hover:bg-muted hover:text-foreground">
                  <X className="h-3.5 w-3.5" />
                </button>
                {corners && cell.id === lastId && corners.right}
              </div>
              <div className="relative min-h-0 flex-1 overflow-hidden" style={rect ? { height: bodyH } : undefined}
                onContextMenu={cell.kind === 'terminal' && !scaled ? (event) => {
                  const picked = event.defaultPrevented ? '' : terminalSelection(event.currentTarget);
                  if (!picked) return; // a program that takes the mouse, or nothing selected: as before
                  event.preventDefault(); setMenu({ id: cell.id, x: event.clientX, y: event.clientY, picked });
                } : undefined}>
                {/* One wrapper, same place in the tree in every role: only its style changes, so nothing remounts. */}
                <div
                  aria-hidden={scaled ? 'true' : undefined}
                  data-cell-scaled={scaled ? 'true' : undefined}
                  style={scaled
                    ? { position: 'absolute', left: 0, bottom: 0, width: full.w, height: Math.max(0, full.h - header), transform: `scale(${scale})`, transformOrigin: 'bottom left', pointerEvents: 'none' }
                    : { position: 'absolute', inset: 0 }}
                >
                  {renderBody(cell)}
                </div>
              </div>
            </div>
          </section>
        );
      })}
      {menu && menuCell && (
        <div ref={menuRef} role="menu" aria-label={t('Cell options')} style={{ position: 'fixed', left: menu.x, top: menu.y }}
          className="z-40 flex w-max min-w-32 flex-col rounded border bg-popover p-1 text-sm shadow">
          {menu.picked && (
            <button data-el="desktop.cell.send-selection" type="button" role="menuitem" className="rounded px-2 py-1 text-left hover:bg-muted"
              onClick={() => { setMenu(null); askWhereTo({ items: [selectionItem(label(menuCell), menu.picked)] }); }}>{t('Send to a chat or a room…')}</button>
          )}
          {onSplit && menuCell.kind === 'terminal' && (['right', 'down'] as const).map((direction) => (
            <button key={direction} type="button" role="menuitem" className="rounded px-2 py-1 text-left hover:bg-muted"
              onClick={() => { setMenu(null); onSplit(direction, menuCell.id); }}>{splitWords[direction]}</button>
          ))}
          {terminalView && menuCell.kind === 'terminal' && menuCell.terminalId && ([['larger', 'Larger text (⌘⇧+)'], ['smaller', 'Smaller text (⌘⇧−)'], ['big', 'Only the terminal, large (⌘⇧F)']] as const).map(([what, words]) => (
            <button key={what} type="button" role="menuitem" className="rounded px-2 py-1 text-left hover:bg-muted"
              onClick={() => { setMenu(null); terminalView.ask(menuCell.terminalId!, what); }}>{t(words)}</button>
          ))}
          <button type="button" role="menuitem" className="rounded px-2 py-1 text-left hover:bg-muted"
            onClick={() => { setMenu(null); onClose(menuCell.id); }}>{t('Close cell')}</button>
        </div>
      )}
      {terminalDividers.map((divider) => (
        <div
          key={`terminal-divider-${divider.path}`}
          role="separator"
          aria-orientation={divider.direction === 'right' ? 'vertical' : 'horizontal'}
          aria-label={t('Resize terminal panes')}
          data-terminal-divider={divider.path}
          className={`absolute z-20 bg-border/80 hover:bg-primary/70 ${divider.direction === 'right' ? 'cursor-col-resize' : 'cursor-row-resize'}`}
          style={{ left: divider.x, top: divider.y, width: divider.w, height: divider.h }}
          onDoubleClick={() => onTerminalDivider?.(divider.path, 0.5)}
          onPointerDown={(event) => {
            if (event.button !== 0 || !onTerminalDivider) return;
            const area = event.currentTarget.parentElement?.getBoundingClientRect();
            if (!area) return;
            dragRef.current = { divider, area };
            event.currentTarget.setPointerCapture?.(event.pointerId);
            event.preventDefault();
          }}
          onPointerMove={(event) => {
            const drag = dragRef.current;
            if (!drag || drag.divider.path !== divider.path || !onTerminalDivider) return;
            const point = divider.direction === 'right' ? event.clientX - drag.area.left : event.clientY - drag.area.top;
            onTerminalDivider(divider.path, (point - divider.start) / Math.max(1, divider.size));
          }}
          onPointerUp={() => { dragRef.current = null; }}
          onPointerCancel={() => { dragRef.current = null; }}
        />
      ))}
    </>
  );
}
