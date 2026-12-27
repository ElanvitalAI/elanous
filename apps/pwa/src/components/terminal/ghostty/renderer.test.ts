// STRIP-CELL-SHOWS-TEXT — a strip cell shows the terminal's bottom rows; a fresh shell has text in its top rows only.
import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { GhosttySnapshot } from './core';
import { emptyBelowPx, renderGhosttyFrame, renderGhosttyPreedit, type GhosttyCanvas } from './renderer';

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
  const metrics = { cellWidth: 8, cellHeight: 17, fontFamily: 'monospace', fontSize: 14 };
  const finished = draw((ctx) => renderGhosttyFrame(ctx, frame([cell('', 0), cell('', 0), cell('한', 1), cell('', 2), cell('글', 1), cell('', 2)]), metrics));
  expect(draw((ctx) => renderGhosttyPreedit(ctx, frame([]), metrics, '한글'))).toEqual(finished);
  expect(finished).toHaveLength(2);
  expect(draw((ctx) => renderGhosttyPreedit(ctx, frame([]), metrics, ''))).toEqual([]);
});
