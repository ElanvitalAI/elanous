// ELS-RIGHTCLICK-SPLIT — the pane's right-click menu (herdr's pane context menu), pure: the items, their box, hit-testing and
// keys. ONE item list for els and the desktop app (apps/desktop/src/pane-context-menu.ts builds its native menu from it).
// User-facing text is English.

import { fitAnsi } from './attach-view.js';

import type { PaneMenuAction, PaneMenuItem } from './pane-menu-items.js';
export { paneMenuItems, tabMenuItems, type PaneMenuAction, type PaneMenuContext, type PaneMenuItem, type TabMenuContext } from './pane-menu-items.js';

export interface PaneMenuState {
  readonly items: readonly PaneMenuItem[];
  /** Screen cell the menu was asked at (0-based). */
  readonly x: number; readonly y: number;
  /** The highlighted row (keys). */
  readonly cursor: number;
}

export interface PaneMenuBox { readonly x: number; readonly y: number; readonly width: number; readonly lines: readonly string[] }

const R = '\u001b[0m';
const DIM = '\u001b[2m';
const REV = '\u001b[7m';
const FRAME = '\u001b[36m';

/** Open at the pointer, the first enabled row highlighted. */
export function openPaneMenu(items: readonly PaneMenuItem[], x: number, y: number): PaneMenuState {
  return { items, x, y, cursor: Math.max(0, items.findIndex((item) => item.enabled)) };
}

/** The box: at the pointer, pushed left / up so it stays on screen (`view` = the area above the status line). A terminal
 *  narrower than the menu gets a menu as wide as the terminal (labels cut, never wrapped). */
export function paneMenuBox(state: PaneMenuState, view: { readonly cols: number; readonly rows: number }, menuCols: number): PaneMenuBox {
  const width = Math.max(4, Math.min(menuCols, view.cols));
  const height = state.items.length + 2;
  const x = Math.max(0, Math.min(state.x, view.cols - width));
  const y = Math.max(0, Math.min(state.y, view.rows - height));
  const inner = width - 2;
  const lines = [`${FRAME}┌${'─'.repeat(inner)}┐${R}`];
  state.items.forEach((item, at) => {
    const hintRoom = item.hint && Bun.stringWidth(item.label) + Bun.stringWidth(item.hint) + 3 <= inner ? item.hint : '';
    const gap = Math.max(1, inner - 1 - Bun.stringWidth(item.label) - Bun.stringWidth(hintRoom));
    const text = fitAnsi(` ${item.label}${hintRoom ? `${' '.repeat(gap)}${hintRoom}` : ''}`, inner);
    const style = !item.enabled ? DIM : at === state.cursor ? REV : '';
    lines.push(`${FRAME}│${R}${style}${text}${R}${FRAME}│${R}`);
  });
  lines.push(`${FRAME}└${'─'.repeat(inner)}┘${R}`);
  return { x, y, width, lines };
}

/** A press at a screen cell (0-based): an item (enabled or not), inside the frame but on no item, or outside the menu. */
export function paneMenuHit(box: PaneMenuBox, items: readonly PaneMenuItem[], x: number, y: number): { kind: 'item'; index: number } | { kind: 'frame' } | { kind: 'outside' } {
  if (x < box.x || x >= box.x + box.width || y < box.y || y >= box.y + box.lines.length) return { kind: 'outside' };
  const row = y - box.y - 1;
  return row >= 0 && row < items.length && x > box.x && x < box.x + box.width - 1 ? { kind: 'item', index: row } : { kind: 'frame' };
}

/** One key while the menu is open: ↑/↓ (k/j) move over enabled rows, Enter picks, Esc (or q) closes, anything else is eaten. */
export function paneMenuKey(state: PaneMenuState, bytes: string): { state: PaneMenuState; pick?: PaneMenuAction; close?: true } {
  if (bytes === '\u001b' || bytes === 'q' || bytes === '\u0003') return { state, close: true };
  if (bytes === '\r' || bytes === '\n') {
    const item = state.items[state.cursor];
    return item?.enabled ? { state, pick: item.action, close: true } : { state };
  }
  const step = bytes === '\u001b[B' || bytes === '\u001bOB' || bytes === 'j' ? 1 : bytes === '\u001b[A' || bytes === '\u001bOA' || bytes === 'k' ? -1 : 0;
  if (step === 0) return { state };
  const n = state.items.length;
  for (let at = 1; at <= n; at++) {
    const next = (state.cursor + step * at + n * n) % n;
    if (state.items[next]!.enabled) return { state: { ...state, cursor: next } };
  }
  return { state };
}
