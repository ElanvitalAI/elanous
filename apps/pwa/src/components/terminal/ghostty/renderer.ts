// DESKTOP-SHELL-1 slice 2 (내부 문서 `DESKTOP-APP` §4.2) — Canvas 2D frame for a libghostty snapshot.
//
// One pure function: snapshot in → draw calls out. No React state, no timers; the surface that owns
// the <canvas> calls it once per animation frame when bytes arrived. Backgrounds are batched into
// runs of equal colour, text is drawn per cell so a wide character spans exactly two columns.

import type { GhosttyColor, GhosttySnapshot } from './core';
import { cellWidthOf } from './input';

/** The subset of CanvasRenderingContext2D the renderer uses (a recording fake satisfies it in tests). */
export interface GhosttyCanvas {
  fillStyle: string | CanvasGradient | CanvasPattern;
  font: string;
  textBaseline: CanvasTextBaseline;
  fillRect(x: number, y: number, w: number, h: number): void;
  fillText(text: string, x: number, y: number): void;
}

export interface GhosttyCellMetrics {
  readonly cellWidth: number;
  readonly cellHeight: number;
  readonly fontFamily: string;
  readonly fontSize: number;
}

export function cssColor(color: GhosttyColor): string {
  return `rgb(${color.r},${color.g},${color.b})`;
}

export function renderGhosttyFrame(ctx: GhosttyCanvas, snapshot: GhosttySnapshot, metrics: GhosttyCellMetrics): void {
  const { cellWidth: cw, cellHeight: ch } = metrics;
  ctx.fillStyle = cssColor(snapshot.background);
  ctx.fillRect(0, 0, snapshot.cols * cw, snapshot.rows * ch);
  ctx.textBaseline = 'top';
  snapshot.rowData.forEach((row, y) => {
    // Background runs (only where a cell differs from the frame background).
    let runStart = -1;
    let runColor = '';
    const flush = (end: number) => {
      if (runStart >= 0) {
        ctx.fillStyle = runColor;
        ctx.fillRect(runStart * cw, y * ch, (end - runStart) * cw, ch);
      }
      runStart = -1;
    };
    row.cells.forEach((cell, x) => {
      const color = cssColor(cell.background);
      const isDefault = color === cssColor(snapshot.background);
      if (isDefault) flush(x);
      else if (runStart < 0 || color !== runColor) { flush(x); runStart = x; runColor = color; }
    });
    flush(row.cells.length);
    // Text.
    row.cells.forEach((cell, x) => {
      if (cell.text === '' || cell.wide === 2) return;
      ctx.font = `${cell.italic ? 'italic ' : ''}${cell.bold ? 'bold ' : ''}${metrics.fontSize}px ${metrics.fontFamily}`;
      ctx.fillStyle = cssColor(cell.foreground);
      ctx.fillText(cell.text, x * cw, y * ch);
      if (cell.underline) ctx.fillRect(x * cw, (y + 1) * ch - 1, (cell.wide === 1 ? 2 : 1) * cw, 1);
    });
  });
  if (snapshot.cursorVisible && snapshot.cursorX >= 0 && snapshot.cursorY >= 0) {
    // On a wide character (Hangul, CJK) the cursor spans both of its columns, like xterm.
    const wide = snapshot.rowData[snapshot.cursorY]?.cells[snapshot.cursorX]?.wide === 1;
    ctx.fillStyle = cssColor(snapshot.foreground);
    ctx.fillRect(snapshot.cursorX * cw, (snapshot.cursorY + 1) * ch - 2, (wide ? 2 : 1) * cw, 2);
  }
}

/** The composing text («ㅎ → 하 → 한») over the cursor cell. It is drawn like the finished text, with the same font, baseline and columns,
 *  so a syllable does not move when it is finished. */
export function renderGhosttyPreedit(ctx: GhosttyCanvas, snapshot: GhosttySnapshot, metrics: GhosttyCellMetrics, text: string): void {
  if (!text) return;
  const { cellWidth: cw, cellHeight: ch } = metrics;
  const letters = [...text];
  const x = Math.max(0, Math.min(snapshot.cols - 1, snapshot.cursorX));
  const y = Math.max(0, Math.min(snapshot.rows - 1, snapshot.cursorY));
  const width = letters.reduce((n, letter) => n + cellWidthOf(letter), 0) * cw;
  ctx.fillStyle = cssColor(snapshot.background);
  ctx.fillRect(x * cw, y * ch, width, ch);
  ctx.textBaseline = 'top';
  ctx.font = `${metrics.fontSize}px ${metrics.fontFamily}`;
  ctx.fillStyle = cssColor(snapshot.foreground);
  let column = x;
  for (const letter of letters) { ctx.fillText(letter, column * cw, y * ch); column += cellWidthOf(letter); }
  ctx.fillRect(x * cw, (y + 1) * ch - 1, width, 1);
}

/** The height of the empty rows under the last text (or the cursor): a fresh shell has its prompt in the top rows only.
 *  A strip cell shows the terminal's bottom, so it moves the picture down by this much (globals.css). */
export function emptyBelowPx(snapshot: Pick<GhosttySnapshot, 'rowData' | 'cursorY'>, cellHeight: number): number {
  let last = Math.max(0, snapshot.cursorY);
  for (let row = snapshot.rowData.length - 1; row > last; row -= 1) if (snapshot.rowData[row]!.text) last = row;
  return Math.max(0, snapshot.rowData.length - 1 - last) * cellHeight;
}
