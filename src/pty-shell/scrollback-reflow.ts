// ELS-SCROLLBACK-REFLOW (대표 12-05 09:25) — history is logical lines, the width is only how they are shown.
//
// S: a pane that was narrow and is wide again showed its old history broken at the narrow width when scrolled up.
// C: the live emulator (xterm) keeps soft-wrap flags and re-wraps its grid on resize, but els addressed history in
//    physical rows: a scrolled view's anchor (PtyHandle.historyLines) pointed at a row number that the re-wrap moved,
//    and the history els saved or read (holder snapshot · restored screen) was cut into rows at the width of the moment.
// Q: how do the scroll position and every copy of the history survive a width change?
// A: (herdr does the same through libghostty: rows carry a wrapped-continuation flag, resize re-wraps, the viewport
//    offset is kept) — a scrolled view is marked by its logical line and the cell offset inside it, and found again
//    after the re-wrap; history leaves the emulator as logical lines (wrapped rows joined) and is wrapped at the width
//    it is shown at, wide characters whole and SGR colours carried across the cut.
//
// Cost: marking and finding walk only the rows between the view and the cursor (bounded by the emulator's scrollback);
// wrapping is one pass per line. Nothing polls; everything runs on a resize or on a read.

const ESC = '\u001b';
const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' });

/** The slice of an xterm buffer line the reflow reads. */
export interface ReflowLine {
  readonly isWrapped: boolean;
  readonly length: number;
  getCell(x: number): { getChars(): string; getWidth(): number } | undefined;
  translateToString(trimRight?: boolean, startColumn?: number, endColumn?: number): string;
}

/** The slice of an xterm buffer the reflow reads. */
export interface ReflowBuffer {
  readonly length: number;
  readonly baseY: number;
  readonly cursorY: number;
  getLine(y: number): ReflowLine | undefined;
}

/** Where a row sits in the history independent of width: its logical line, counted back from the cursor's logical line,
 *  and the cell offset of the row's first cell inside that logical line. */
export interface ReflowMark {
  readonly linesAboveCursor: number;
  readonly cellOffset: number;
}

const wrapped = (buffer: ReflowBuffer, y: number): boolean => buffer.getLine(y)?.isWrapped === true;

/** First row of the logical line that row `y` belongs to. */
function lineStart(buffer: ReflowBuffer, y: number): number {
  let at = y;
  while (at > 0 && wrapped(buffer, at)) at -= 1;
  return at;
}

/** Cells row `y` contributes to its logical line: the whole row, less the blank cell a wide character left at the end when
 *  it did not fit and moved down to the next (continuation) row. */
function rowCells(buffer: ReflowBuffer, y: number): number {
  const line = buffer.getLine(y);
  if (!line) return 0;
  const next = buffer.getLine(y + 1);
  if (!next?.isWrapped) return line.length;
  const last = line.getCell(line.length - 1);
  const first = next.getCell(0);
  return last && last.getChars() === '' && last.getWidth() === 1 && first?.getWidth() === 2 ? line.length - 1 : line.length;
}

/** Mark row `top` (an absolute buffer row) so it can be found after the buffer is re-wrapped. Undefined = nothing to keep. */
export function markRow(buffer: ReflowBuffer, top: number): ReflowMark | undefined {
  if (!Number.isInteger(top) || top < 0 || top >= buffer.length) return undefined;
  const cursorStart = lineStart(buffer, Math.min(buffer.length - 1, buffer.baseY + buffer.cursorY));
  const start = lineStart(buffer, top);
  if (start > cursorStart) return undefined;           // below the cursor's line: nothing a scrolled view shows
  let cellOffset = 0;
  for (let y = start; y < top; y++) cellOffset += rowCells(buffer, y);
  let linesAboveCursor = 0;
  for (let y = start + 1; y <= cursorStart; y++) if (!wrapped(buffer, y)) linesAboveCursor += 1;
  return { linesAboveCursor, cellOffset };
}

/** The row of a re-wrapped buffer that holds `mark`; a line trimmed off the top resolves to row 0 (the oldest kept). */
export function findRow(buffer: ReflowBuffer, mark: ReflowMark): number {
  if (buffer.length === 0) return 0;
  let start = lineStart(buffer, Math.min(buffer.length - 1, buffer.baseY + buffer.cursorY));
  for (let left = mark.linesAboveCursor; left > 0; left--) {
    if (start === 0) return 0;
    start = lineStart(buffer, start - 1);
  }
  let row = start;
  let cells = mark.cellOffset;
  while (wrapped(buffer, row + 1)) {
    const width = rowCells(buffer, row);
    if (cells < width) break;
    cells -= width;
    row += 1;
  }
  return row;
}

/** The text of rows [from, to) as logical lines: a wrapped run is one line (no cut, no padding cell from a wide
 *  character); a run that began above `from` is joined from `from`. Trailing blanks of a line are dropped. */
export function logicalLines(buffer: ReflowBuffer, from: number, to: number): string[] {
  const out: string[] = [];
  let current: string | undefined;
  const end = Math.min(to, buffer.length);
  for (let y = Math.max(0, from); y < end; y++) {
    const line = buffer.getLine(y);
    if (!line) continue;
    const continues = wrapped(buffer, y + 1) && y + 1 < end;
    const text = continues ? line.translateToString(false, 0, rowCells(buffer, y)) : line.translateToString(true);
    if (line.isWrapped && current !== undefined) current += text;
    else { if (current !== undefined) out.push(current); current = text; }
  }
  if (current !== undefined) out.push(current);
  return out;
}

/** Terminal cells of one grapheme (wide characters — Korean, CJK, most emoji — are 2). */
function cellsOf(segment: string): number {
  return Bun.stringWidth(segment);
}

/** `line` cut into rows of at most `cols` cells: a wide character never splits (it moves to the next row whole), and an
 *  SGR colour that is on at a cut is closed at the end of the row and opened again at the start of the next. Escape
 *  sequences take no cells. A line that fits comes back as itself. */
export function wrapAnsiLine(line: string, cols: number): string[] {
  const width = Math.max(1, Math.floor(cols));
  if (cellsOf(line.replace(/\u001b\[[0-9;:?]*[ -/]*[@-~]/g, '')) <= width) return [line];
  const rows: string[] = [];
  let row = '';
  let used = 0;
  let sgr = '';                                         // the SGR sequences in force since the last reset
  let index = 0;
  const flush = (): void => {
    rows.push(sgr ? `${row}${ESC}[0m` : row);
    row = sgr;
    used = 0;
  };
  while (index < line.length) {
    if (line[index] === ESC) {
      const match = /^\u001b\[[0-9;:?]*[ -/]*[@-~]/.exec(line.slice(index)) ?? /^\u001b[\s\S]?/.exec(line.slice(index));
      const seq = match![0];
      if (seq.endsWith('m') && seq.startsWith(`${ESC}[`)) {
        const params = seq.slice(2, -1);
        sgr = params === '' || params === '0' ? '' : sgr + seq;
      }
      row += seq;
      index += seq.length;
      continue;
    }
    const nextEsc = line.indexOf(ESC, index);
    const text = line.slice(index, nextEsc < 0 ? line.length : nextEsc);
    for (const { segment } of graphemes.segment(text)) {
      const cells = cellsOf(segment);
      if (used + cells > width && used > 0) flush();
      row += segment;
      used += cells;
    }
    index += text.length;
  }
  rows.push(row);
  return rows;
}

/** Saved history (logical lines, `\n`-separated) shown at `cols`: every line wrapped, none clipped. */
export function wrapText(text: string, cols: number): string {
  return text.split('\n').flatMap((line) => wrapAnsiLine(line, cols)).join('\n');
}
