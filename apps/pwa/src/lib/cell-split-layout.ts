// Terminal-only split view. Reuse the pane tree so a split divides the selected leaf, not the entire window.
import { paneRects, splitPane, type PaneLayout } from './terminal-pane-tree';
import type { CellLayout, CellSpec } from './cell-layout';

export function cellSplitLayout(base: CellLayout, cells: readonly CellSpec[], width: number, height: number): CellLayout {
  if (base.view === 'grid' || cells.length < 2 || cells.some((c) => c.kind !== 'terminal') || !cells.some((c) => c.split)) return base;
  const first = cells[0]!;
  let tree: PaneLayout = { root: { kind: 'pane', id: first.id, terminalId: first.terminalId ?? first.id, launcher: first.launcher ?? null }, focus: first.id, view: 'tiles', full: false };
  for (const cell of cells.slice(1)) {
    const target = cell.split?.target ?? first.id;
    const direction = cell.split?.direction ?? 'right';
    const mint = { pane: () => cell.id, terminal: () => cell.terminalId ?? cell.id };
    const next = splitPane(tree, target, direction, mint, cells.length);
    tree = next === tree ? splitPane(tree, first.id, direction, mint, cells.length) : next;
  }
  const byId = new Map(cells.map((c) => [c.id, c]));
  const slots = paneRects(tree).map((r) => {
    const cell = byId.get(r.id)!;
    const x = Math.round(r.x * width), y = Math.round(r.y * height);
    return { id: r.id, kind: cell.kind, role: 'focus' as const, attention: !!cell.attention, x, y, w: Math.round((r.x + r.w) * width) - x, h: Math.round((r.y + r.h) * height) - y };
  });
  return { ...base, slots, stripAs: 'none', strip: null };
}
