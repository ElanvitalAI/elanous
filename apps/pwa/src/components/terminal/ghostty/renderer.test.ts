// STRIP-CELL-SHOWS-TEXT — a strip cell shows the terminal's bottom rows; a fresh shell has text in its top rows only.
import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { GhosttyRuntime, GhosttyTerminalCore, type GhosttySnapshot } from './core';
import { emptyBelowPx, letterBaseline, renderGhosttyFrame, renderGhosttyPreedit, type GhosttyCanvas } from './renderer';

const screen = (rows: string[], cursorY: number) => ({ cursorY, rowData: rows.map((text) => ({ text, cells: [] })) });

test('the empty rows under the last text are measured, so the prompt can be moved into view', () => {
  expect(emptyBelowPx(screen(['~/work', '> ', '', '', ''], 1), 16)).toBe(48);
  expect(emptyBelowPx(screen(['a', 'b', 'c'], 2), 16)).toBe(0); // a full screen does not move
  expect(emptyBelowPx(screen(['prompt', '', 'status line', ''], 0), 16)).toBe(16); // text under the cursor counts
  expect(emptyBelowPx(screen(['a', '', '', ''], 2), 16)).toBe(16); // so does the cursor on an empty row
  expect(emptyBelowPx(screen(['', '', ''], -1), 16)).toBe(32); // hidden cursor, nothing printed yet
});

test('only a scaled cell moves its terminal picture', () => {
  const css = readFileSync(join(import.meta.dir, '../../../app/globals.css'), 'utf8');
  expect(css).toContain('[data-cell-scaled] .ghostty-screen { transform: translateY(var(--term-empty-below, 0px)); }');
});

test('a syllable stands at the same place while it is composed and when it is finished', () => {
  const black = { r: 0, g: 0, b: 0 }, white = { r: 255, g: 255, b: 255 };
  const cell = (text: string, wide: number) => ({ text, wide, foreground: white, background: black, bold: false, italic: false, underline: false });
  const frame = (cells: unknown[]) => ({ cols: 6, rows: 3, cursorX: 2, cursorY: 1, cursorVisible: true, foreground: white, background: black,
    rowData: [{ text: '', cells: [] }, { text: '', cells }, { text: '', cells: [] }] }) as unknown as GhosttySnapshot;
  const draw = (run: (ctx: GhosttyCanvas) => void) => {
    const calls: string[] = [];
    const ctx = { fillStyle: '', font: '', textBaseline: 'alphabetic' as CanvasTextBaseline, fillRect() {},
      fillText(text: string, x: number, y: number) { calls.push([text, x, y, ctx.font, ctx.textBaseline, ctx.fillStyle].join('|')); } };
    run(ctx);
    return calls;
  };
  const metrics = { cellWidth: 8, cellHeight: 17, fontFamily: 'monospace', fontSize: 14, baseline: 13 };
  const finished = draw((ctx) => renderGhosttyFrame(ctx, frame([cell('', 0), cell('', 0), cell('한', 1), cell('', 2), cell('글', 1), cell('', 2)]), metrics));
  expect(draw((ctx) => renderGhosttyPreedit(ctx, frame([]), metrics, '한글'))).toEqual(finished);
  expect(finished).toHaveLength(2);
  expect(draw((ctx) => renderGhosttyPreedit(ctx, frame([]), metrics, ''))).toEqual([]);
});

// CEO-TERMINAL-LETTERS (12-28, the CEO's picture of els in the app): Hangul stood apart, letters lost their top on coloured rows, and a row with 🛰️ moved.
test('a Hangul letter fills its two columns and stands in their middle, an emoji is no wider than them', () => {
  const black = { r: 0, g: 0, b: 0 }, white = { r: 255, g: 255, b: 255 };
  const cell = (text: string, wide: number) => ({ text, wide, foreground: white, background: black, bold: false, italic: false, underline: false });
  const drawn: { text: string; x: number; y: number; size: number }[] = [];
  const advance = (text: string, size: number): number => (text === '가' ? 0.86 : text === '⭐' ? 1.25 : 0.6) * size; // 출처: #60114 (Apple SD Gothic Neo, Apple Color Emoji and JetBrains Mono, em)
  const ctx = { fillStyle: '', font: '', textBaseline: 'top' as CanvasTextBaseline, fillRect() {},
    measureText: (text: string) => ({ width: advance(text, parseFloat(ctx.font)) }),
    fillText(text: string, x: number, y: number) { drawn.push({ text, x, y, size: parseFloat(ctx.font) }); } };
  const metrics = { cellWidth: 7.8, cellHeight: 16, fontFamily: 'letters', fontSize: 13, baseline: letterBaseline(16, 13) };
  renderGhosttyFrame(ctx, { cols: 6, rows: 1, cursorX: 0, cursorY: 0, cursorVisible: false, foreground: white, background: black,
    rowData: [{ text: '', cells: [cell('가', 1), cell('', 2), cell('⭐', 1), cell('', 2), cell('a', 0)] }] } as unknown as GhosttySnapshot, metrics);
  for (const [at, letter] of drawn.slice(0, 2).entries()) {
    const width = advance(letter.text, letter.size), left = letter.x - at * 15.6, right = 15.6 - left - width;
    expect(Math.abs(left - right)).toBeLessThan(0.1); // 출처: #60447 geometry of one cell
    expect(left).toBeGreaterThanOrEqual(0); // 출처: #60447 geometry of one cell
    expect(left).toBeLessThan(1.5); // 출처: #60114 (it was 4.4 px on one side)
  }
  expect(drawn[2]).toMatchObject({ text: 'a', x: 4 * 7.8, size: 13 }); // 출처: #60447 geometry of one cell
  // Capitals (0.73 em) have the same room above and below, so a coloured row does not cut them.
  const above = letterBaseline(16, 13) - 0.73 * 13, below = 16 - letterBaseline(16, 13);
  expect(Math.abs(above - below)).toBeLessThanOrEqual(1); // 출처: #60447 geometry of one cell
});

test('a picture made of two signs takes two columns, also after the screen was set back', () => {
  const wasm = readFileSync(new URL('../../../../public/libghostty/ghostty-vt.wasm', import.meta.url));
  const core = new GhosttyTerminalCore(GhosttyRuntime.fromBytes(wasm), 20, 2);
  const at = (letter: string) => core.snapshot().rowData[0]!.cells.findIndex((cell) => cell.text === letter);
  core.write('🛰️A');
  expect(at('A')).toBe(2);
  core.resetAndWrite('🛰️A');
  expect(at('A')).toBe(2);
  core.dispose();
});
