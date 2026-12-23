// STRIP-CELL-SHOWS-TEXT — a strip cell shows the terminal's bottom rows; a fresh shell has text in its top rows only.
import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { emptyBelowPx } from './renderer';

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
