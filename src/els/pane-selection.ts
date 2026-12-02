// ELS-PANE-COPY (대표 12-02 09:1x «마우스 복사가 메인 탭 영역만 · 복사할 때마다 사이드탭까지 걸리니 힘듭니다»).
// The terminal's own drag selection takes whole screen rows — the side list rides along. herdr's answer
// (ref:herdr/src/client/shell/mouse.rs · src/selection.rs): the multiplexer captures the mouse, a left drag inside a pane
// that does not track its own mouse becomes the multiplexer's selection CLAMPED to that pane's inner rect, and the
// release copies it — the native clipboard on a local machine, OSC 52 over SSH / WSL (or when the native tool fails).
// A pane that tracks its own mouse (vim, lazygit, a TUI) keeps getting the drag as its own report.
// Pure helpers here; attach-app.ts owns the gesture.

const ESCAPE = /\u001b\[[0-9;:?<=> ]*[@-~]|\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)?|\u001b[^[\]]?/g;
const CURSOR_HEADER = /^\[screen \d+x\d+ cursor=\(row \d+, col \d+, visible (?:true|false)\)\]\n/;
const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' });

/** A point in PANE cells (0-based row, 0-based column). */
export interface Cell { readonly row: number; readonly col: number }

export interface PaneSelection { readonly anchor: Cell; readonly cursor: Cell; readonly dragged: boolean }

/** The frame's body rows (the `[screen …]` header and colours dropped) as cells: a wide character takes its cell and
 *  leaves '' in the next one, so a column index is a screen column. */
export function frameCells(frame: string): string[][] {
  const body = frame.replace(CURSOR_HEADER, '').replace(/^\[screen [^\]]*\]\n/, '').replace(/\n+$/, '');
  if (!body) return [];
  return body.split('\n').map((line) => {
    const cells: string[] = [];
    for (const { segment } of graphemes.segment(line.replace(ESCAPE, ''))) {
      const width = Bun.stringWidth(segment);
      if (width <= 0) { if (cells.length) cells[cells.length - 1] += segment; continue; }
      cells.push(segment);
      for (let extra = 1; extra < width; extra++) cells.push('');
    }
    return cells;
  });
}

/** A pointer cell clamped into the pane rect (cols × rows). */
export function clampCell(cell: Cell, cols: number, rows: number): Cell {
  return { row: Math.max(0, Math.min(rows - 1, cell.row)), col: Math.max(0, Math.min(cols - 1, cell.col)) };
}

const ordered = (sel: PaneSelection): [Cell, Cell] => {
  const { anchor: a, cursor: b } = sel;
  return a.row < b.row || (a.row === b.row && a.col <= b.col) ? [a, b] : [b, a];
};

/** The selected text: stream order like a terminal (first row from the start column, last row up to the end column,
 *  rows between whole), trailing blanks of each row dropped, rows joined with \n. */
export function selectionText(frame: string, sel: PaneSelection, cols: number): string {
  const cells = frameCells(frame);
  const [start, end] = ordered(sel);
  const out: string[] = [];
  for (let row = start.row; row <= end.row; row++) {
    const line = cells[row] ?? [];
    const from = row === start.row ? start.col : 0;
    const to = row === end.row ? end.col : cols - 1;
    out.push(line.slice(from, to + 1).join('').replace(/\s+$/, ''));
  }
  return out.join('\n');
}

/** The frame with the selected cells drawn in reverse video. Rows the selection touches lose their colours while the
 *  drag lasts (they are redrawn plain); every other row is kept byte for byte. */
export function highlightSelection(frame: string, sel: PaneSelection, cols: number): string {
  const header = /^(\[screen [^\]]*\]\n)/.exec(frame)?.[1] ?? '';
  const body = frame.slice(header.length).split('\n');
  const cells = frameCells(frame);
  const [start, end] = ordered(sel);
  for (let row = start.row; row <= end.row && row < Math.max(body.length, end.row + 1); row++) {
    const line = cells[row] ?? [];
    while (line.length < cols) line.push(' ');
    const from = row === start.row ? start.col : 0;
    const to = row === end.row ? end.col : cols - 1;
    body[row] = `${line.slice(0, from).join('')}\u001b[7m${line.slice(from, to + 1).join('')}\u001b[27m${line.slice(to + 1).join('')}`;
  }
  return header + body.join('\n');
}

/** OSC 52 clipboard write (BEL-terminated: some terminals honour only BEL — herdr osc52_sequence). */
export function osc52(text: string): string {
  return `\u001b]52;c;${Buffer.from(text, 'utf8').toString('base64')}\u0007`;
}

/** herdr should_prefer_osc52: over SSH, in a VS Code remote shell or WSL the native clipboard is on another machine. */
export function preferOsc52(env: Readonly<Record<string, string | undefined>>, platform: string): boolean {
  return !!(env.SSH_CONNECTION || env.SSH_TTY || env.VSCODE_IPC_HOOK_CLI || env.WSL_DISTRO_NAME || env.WSL_INTEROP) || platform !== 'darwin';
}

/** Copy `text`: pbcopy on a local Mac, OSC 52 through the person's terminal otherwise (or when pbcopy fails). */
export function copyText(text: string, env: Readonly<Record<string, string | undefined>>, write: (bytes: string) => void,
  native: (text: string) => boolean = pbcopy, platform: string = process.platform): void {
  if (!preferOsc52(env, platform) && native(text)) return;
  write(osc52(text));
}

function pbcopy(text: string): boolean {
  try { return Bun.spawnSync(['pbcopy'], { stdin: new TextEncoder().encode(text), stdout: 'ignore', stderr: 'ignore' }).exitCode === 0; } catch { return false; }
}
