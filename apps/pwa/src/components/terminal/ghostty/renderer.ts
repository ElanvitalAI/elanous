// DESKTOP-SHELL-1 slice 2 (내부 문서 `DESKTOP-APP` §4.2) — Canvas 2D frame for a libghostty snapshot.
//
// One pure function: snapshot in → draw calls out. No React state, no timers; the surface that owns
// the <canvas> calls it once per animation frame when bytes arrived. Backgrounds are batched into
// runs of equal colour, text is drawn per cell so a wide character spans exactly two columns.

import type { GhosttyColor, GhosttySnapshot } from './core';
import { cellWidthOf } from './input';
import { cursorPaint, joins, paintCell, type CellPaint, type FramePaint } from './look-paint';

/** The subset of CanvasRenderingContext2D the renderer uses (a recording fake satisfies it in tests). */
export interface GhosttyCanvas {
  fillStyle: string | CanvasGradient | CanvasPattern;
  font: string;
  textBaseline: CanvasTextBaseline;
  globalAlpha?: number;
  fillRect(x: number, y: number, w: number, h: number): void;
  clearRect?(x: number, y: number, w: number, h: number): void;
  fillText(text: string, x: number, y: number): void;
  measureText?(text: string): { readonly width: number };
}

export interface GhosttyCellMetrics {
  readonly cellWidth: number;
  readonly cellHeight: number;
  readonly fontFamily: string;
  readonly fontSize: number;
  /** From the top of a cell down to the line the letters stand on (letterBaseline). */
  readonly baseline: number;
}

export function cssColor(color: GhosttyColor): string {
  return `rgb(${color.r},${color.g},${color.b})`;
}

/** The line the letters stand on, so that the font's own box is centred in the cell. Drawn from the cell's top (`textBaseline: 'top'`) the
 *  letters stood 3 px too high and lost their upper edge on a coloured row (the CEO's screen, 12-28). */
export function letterBaseline(cellHeight: number, fontSize: number, font?: { fontBoundingBoxAscent?: number; fontBoundingBoxDescent?: number }): number {
  const ascent = font?.fontBoundingBoxAscent || fontSize * 1.02, descent = font?.fontBoundingBoxDescent || fontSize * 0.3; // not-policy: JetBrains Mono's own box
  return Math.round(cellHeight + ascent - descent) / 2;
}

const WIDE_FILL = 0.95; // not-policy: how much of its two columns a wide letter fills
const WIDE_GROW = 1.15; // not-policy: a taller letter would leave its row
const WIDE_KEPT = 4096; // not-policy: letters whose width is remembered
const widths = new Map<string, number>();
export function forgetLetterWidths(): void { widths.clear(); }

/** One letter in its columns. A wide one comes from another font, whose Hangul is narrower than two columns (the words stood apart: «발 행 창») and
 *  whose emoji is wider: it is drawn at the size that fits, in the middle of its two columns. */
function drawLetter(ctx: GhosttyCanvas, text: string, x: number, y: number, wide: boolean, style: string, m: GhosttyCellMetrics): void {
  const font = (size: number): string => `${style}${size}px ${m.fontFamily}`, base = y * m.cellHeight + m.baseline;
  ctx.font = font(m.fontSize);
  if (!wide || !ctx.measureText) { ctx.fillText(text, x * m.cellWidth, base); return; }
  const key = `${ctx.font}|${text}`, room = 2 * m.cellWidth;
  let width = widths.get(key);
  if (width === undefined) {
    if (widths.size >= WIDE_KEPT) widths.clear();
    widths.set(key, width = ctx.measureText(text).width);
  }
  const scale = width > 0 ? Math.min(WIDE_GROW, (room * WIDE_FILL) / width) : 1;
  ctx.font = font(Math.round(m.fontSize * scale * 100) / 100);
  ctx.fillText(text, x * m.cellWidth + Math.max(0, room - width * scale) / 2, base);
}

export function renderGhosttyFrame(ctx: GhosttyCanvas, snapshot: GhosttySnapshot, metrics: GhosttyCellMetrics, paint?: FramePaint): void {
  if (paint) { renderLook(ctx, snapshot, metrics, paint); return; }
  const { cellWidth: cw, cellHeight: ch } = metrics;
  ctx.fillStyle = cssColor(snapshot.background);
  ctx.fillRect(0, 0, snapshot.cols * cw, snapshot.rows * ch);
  ctx.textBaseline = 'alphabetic';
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
      ctx.fillStyle = cssColor(cell.foreground);
      drawLetter(ctx, cell.text, x, y, cell.wide === 1, `${cell.italic ? 'italic ' : ''}${cell.bold ? 'bold ' : ''}`, metrics);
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

/** The same frame in the look the person chose (./look-paint.ts). */
function renderLook(ctx: GhosttyCanvas, snapshot: GhosttySnapshot, metrics: GhosttyCellMetrics, paint: FramePaint): void {
  const { cellWidth: cw, cellHeight: ch } = metrics, width = snapshot.cols * cw, height = snapshot.rows * ch;
  // Columns are not whole pixels wide: a colour that ends inside a pixel would show a thin seam to the next one.
  const at = (column: number): number => Math.round(column * cw);
  const alpha = (value: number): void => { ctx.globalAlpha = value; };
  alpha(1);
  // Not solid: the box behind the canvas has the background in its colour and strength; the canvas must not add it again.
  if (paint.opacity < 1 && ctx.clearRect) ctx.clearRect(0, 0, width, height);
  else { ctx.fillStyle = cssColor(snapshot.background); ctx.fillRect(0, 0, width, height); }
  ctx.textBaseline = 'alphabetic';
  const { cursorX, cursorY } = snapshot, cursorCell = snapshot.rowData[cursorY]?.cells[cursorX];
  const cursorOn = snapshot.cursorVisible && cursorX >= 0 && cursorY >= 0;
  const shape = snapshot.cursorShape === 'block' && !paint.focused ? 'block_hollow' : snapshot.cursorShape ?? 'block';
  const cursor = cursorPaint(snapshot, cursorCell, paint.look), cursorLeft = at(cursorX), cursorWidth = at(cursorX + (cursorCell?.wide === 1 ? 2 : 1)) - cursorLeft;
  snapshot.rowData.forEach((row, y) => {
    const paints: CellPaint[] = row.cells.map((cell, x) => paintCell(cell, x, y, snapshot, paint));
    for (let x = 0; x < paints.length;) {
      const { back, backOpacity } = paints[x]!; let end = x + 1;
      if (!back) { x = end; continue; }
      const colour = cssColor(back);
      while (end < paints.length && paints[end]!.back && paints[end]!.backOpacity === backOpacity && cssColor(paints[end]!.back!) === colour) end += 1;
      alpha(backOpacity); ctx.fillStyle = colour; ctx.fillRect(at(x), y * ch, at(end) - at(x), ch);
      x = end;
    }
    const block = cursorOn && y === cursorY && shape === 'block';
    if (block) { alpha(paint.look.cursorOpacity); ctx.fillStyle = cssColor(cursor.colour); ctx.fillRect(cursorLeft, y * ch, cursorWidth, ch); }
    for (let x = 0; x < row.cells.length;) {
      const cell = row.cells[x]!, style = `${cell.italic ? 'italic ' : ''}${cell.bold ? 'bold ' : ''}`; let end = x + 1;
      if (cell.text === '' || cell.wide === 2) { x = end; continue; }
      const under = block && x === cursorX, colour = cssColor(under ? cursor.text : paints[x]!.text);
      alpha(paints[x]!.textOpacity); ctx.fillStyle = colour;
      // Signs of one colour side by side go to the font together, so that it can join them. The cursor parts them, as in Ghostty.
      if (paint.look.ligatures && !under && joins(cell)) {
        while (end < row.cells.length && !(cursorOn && y === cursorY && end === cursorX) && joins(row.cells[end]) && row.cells[end]!.bold === cell.bold && row.cells[end]!.italic === cell.italic
          && row.cells[end]!.faint === cell.faint && cssColor(paints[end]!.text) === colour) end += 1;
      }
      const text = end > x + 1 ? row.cells.slice(x, end).map((one) => one.text).join('') : cell.text;
      const together = end > x + 1 && (ctx.font = `${style}${metrics.fontSize}px ${metrics.fontFamily}`, Math.abs((ctx.measureText?.(text).width ?? 0) - (end - x) * cw) < 1); // not-policy: less than a pixel off its columns
      if (together) ctx.fillText(text, x * cw, y * ch + metrics.baseline);
      else { end = x + 1; drawLetter(ctx, cell.text, x, y, cell.wide === 1, style, metrics); }
      for (let one = x; one < end; one += 1) if (row.cells[one]!.underline) ctx.fillRect(at(one), (y + 1) * ch - 1, at(one + (row.cells[one]!.wide === 1 ? 2 : 1)) - at(one), 1);
      x = end;
    }
  });
  if (cursorOn && shape !== 'block') {
    const left = cursorLeft, top = cursorY * ch, line = Math.max(1, Math.round(metrics.fontSize / 10)); // not-policy: a thin line that grows with the letters
    alpha(paint.look.cursorOpacity); ctx.fillStyle = cssColor(cursor.colour);
    if (shape === 'bar') ctx.fillRect(left, top, line, ch);
    else if (shape === 'underline') ctx.fillRect(left, top + ch - line, cursorWidth, line);
    else { ctx.fillRect(left, top, cursorWidth, 1); ctx.fillRect(left, top + ch - 1, cursorWidth, 1); ctx.fillRect(left, top, 1, ch); ctx.fillRect(left + cursorWidth - 1, top, 1, ch); }
  }
  alpha(1);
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
  ctx.textBaseline = 'alphabetic';
  ctx.fillStyle = cssColor(snapshot.foreground);
  let column = x;
  for (const letter of letters) { drawLetter(ctx, letter, column, y, cellWidthOf(letter) === 2, '', metrics); column += cellWidthOf(letter); }
  ctx.fillRect(x * cw, (y + 1) * ch - 1, width, 1);
}

/** The height of the empty rows under the last text (or the cursor): a fresh shell has its prompt in the top rows only.
 *  A strip cell shows the terminal's bottom, so it moves the picture down by this much (globals.css). */
export function emptyBelowPx(snapshot: Pick<GhosttySnapshot, 'rowData' | 'cursorY'>, cellHeight: number): number {
  let last = Math.max(0, snapshot.cursorY);
  for (let row = snapshot.rowData.length - 1; row > last; row -= 1) if (snapshot.rowData[row]!.text) last = row;
  return Math.max(0, snapshot.rowData.length - 1 - last) * cellHeight;
}
