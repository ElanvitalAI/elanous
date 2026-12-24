'use client';

import type { ReactNode } from 'react';
import { AppWindow, ExternalLink, FolderTree, Globe, MessageSquare, SquareTerminal, X } from 'lucide-react';
import { STATUS_COLOR } from '@/lib/desktop-home';
import { stripItemRects, type CellLayout, type CellRect, type CellSpec, type CellStatusView, type DesktopCellLayoutPolicy } from '@/lib/cell-layout';
import { nativeLine } from './cell-native';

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
  readonly onSplit?: (() => void) | undefined;
  /** The cell's status word (terminal cells; null = not read yet / not a terminal). */
  readonly status?: (cell: CellSpec) => CellStatusView | null;
}

/**
 * The cells, each placed absolutely from the layout under the same key in every role (focus · dual · grid · strip mini ·
 * strip row · tab · absent), so a move never remounts what runs inside. A strip cell is drawn at the focus slot's size,
 * scaled down, its bottom (the latest lines) in view; a click on it gives it the focus.
 */
export function CellArea({ cells, chatSpace = false, focusId, layout, policy, box, label, renderBody, onFocus, onClose, onSplit, status }: CellAreaProps) {
  const slotById = new Map((layout?.slots ?? []).map((s) => [s.id, s]));
  const stripById = new Map((layout ? stripItemRects(policy, layout) : []).map((s) => [s.id, s]));
  const focusSlot = layout?.slots.find((s) => s.role === 'focus' || s.role === 'dual-right') ?? null;
  const full = { w: focusSlot?.w ?? box.w, h: focusSlot?.h ?? box.h };
  // A cell's header = one strip row: a folded cell shows exactly its header.
  const header = policy.strip.rowHeightPx;
  return (
    <>
      {cells.map((cell) => {
        const slot = slotById.get(cell.id);
        const item = stripById.get(cell.id);
        const rect: CellRect | null = slot ?? item ?? null;
        const focused = focusId === cell.id;
        const scaled = !slot && !!item; // strip: the cell at the focus slot's size, scaled down, its bottom in view
        const bodyH = rect ? Math.max(0, rect.h - header) : 0;
        const scale = scaled && full.w > 0 ? rect!.w / full.w : 1;
        return (
          <section
            key={cell.id}
            aria-label={`${label(cell)} cell`}
            data-cell={cell.id}
            data-cell-kind={cell.kind}
            data-cell-session={cell.terminalId}
            data-cell-role={slot ? slot.role : item ? `strip-${item.mode}` : 'absent'}
            data-cell-focused={focused ? 'true' : undefined}
            data-cell-attention={cell.attention ? 'true' : undefined}
            onPointerDownCapture={() => { if (!focused && slot) onFocus(cell.id); }}
            onClick={scaled ? () => onFocus(cell.id) : undefined}
            style={chatSpace ? { position: 'absolute', inset: 0 } : rect ? { position: 'absolute', left: rect.x, top: rect.y, width: rect.w, height: rect.h } : { position: 'absolute', left: 0, top: 0, width: full.w, height: full.h, visibility: 'hidden', pointerEvents: 'none' }}
            className={`flex min-h-0 min-w-0 flex-col ${chatSpace ? '' : 'p-0.5'}`}
          >
            <div className={`flex min-h-0 flex-1 flex-col overflow-hidden ${chatSpace ? '' : 'rounded-sm border'} ${focused ? 'border-primary/70' : cell.attention ? 'border-amber-500' : 'border-border'}`}>
              <div
                hidden={chatSpace}
                className={`shrink-0 ${chatSpace ? 'hidden' : 'flex'} items-center gap-1.5 border-b border-border px-2 text-xs ${cell.attention ? "bg-amber-500/15" : "bg-muted/40"}`}
                style={{ height: header - 2 }}
                onClick={scaled ? () => onFocus(cell.id) : undefined}
                role={scaled ? 'button' : undefined}
                title={scaled ? `Show ${label(cell)}` : undefined}
              >
                {cell.kind === 'chat' ? <MessageSquare className="h-3.5 w-3.5 text-muted-foreground" aria-hidden="true" />
                  : cell.kind === 'browser' ? <Globe className="h-3.5 w-3.5 text-muted-foreground" aria-hidden="true" />
                  : cell.kind === 'files' ? <FolderTree className="h-3.5 w-3.5 text-muted-foreground" aria-hidden="true" />
                  : cell.kind === 'screen' ? <AppWindow className="h-3.5 w-3.5 text-muted-foreground" aria-hidden="true" />
                  : <SquareTerminal className="h-3.5 w-3.5 text-muted-foreground" aria-hidden="true" />}
                {cell.attention && <span aria-label="Needs you" data-cell-needs-you className="shrink-0 font-semibold text-amber-600">⚠</span>}
                <span className="truncate font-medium text-foreground">{label(cell)}</span>
                {(() => {
                  const view = status?.(cell);
                  if (!view) return null;
                  return (
                    <span data-cell-status={view.dot} title={view.reason ? `${view.label} · ${view.reason}` : view.label} className="flex shrink-0 items-center gap-1 text-muted-foreground">
                      <span aria-hidden="true" className="inline-block h-1.5 w-1.5 rounded-full" style={{ background: STATUS_COLOR[view.dot] }} />
                      {view.label}
                    </span>
                  );
                })()}
                <span className="flex-1" />
                {!scaled && cell.kind === 'browser' && (
                  <button type="button" onClick={(e) => { e.stopPropagation(); nativeLine('popout'); }} title="Pop the browser out into its own window (⇧⌘O)" aria-label="Pop out"
                    className="inline-flex h-5 w-5 items-center justify-center rounded hover:bg-muted">
                    <ExternalLink className="h-3.5 w-3.5" />
                  </button>
                )}
                {!scaled && onSplit && (
                  <details className="relative" onClick={(event) => event.stopPropagation()}>
                    <summary aria-label="Cell options" className="cursor-pointer list-none px-1">⋯</summary>
                    <button type="button" className="absolute right-0 z-20 rounded border bg-popover px-2 py-1" onClick={(event) => {
                      event.currentTarget.closest('details')?.removeAttribute('open');
                      onSplit();
                    }}>Split</button>
                  </details>
                )}
                {!scaled && (
                  <button type="button" onClick={(e) => { e.stopPropagation(); onClose(cell.id); }} title={cell.kind === 'chat' ? 'Close the chat cell (the conversation stays)' : 'Close cell (⌘W)'} aria-label="Close cell"
                    className="inline-flex h-5 w-5 items-center justify-center rounded hover:bg-muted">
                    <X className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>
              <div className="relative min-h-0 flex-1 overflow-hidden" style={rect ? { height: bodyH } : undefined}>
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
    </>
  );
}
