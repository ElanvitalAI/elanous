// Leaf module — xterm buffer → SVG renderer and SVG → PNG (sharp, loaded lazily), moved verbatim from
// tool-runtime/web-terminal-screenshot.ts (which re-exports it). No src imports: pty-shell/registry.ts and
// capture/svg-png-isolated.ts load it without the screenshot tool's graph (CHAIN-CUT-PTY-REGISTRY).

// ── Color resolution ────────────────────────────────────────────────

// Standard 16 ANSI colors (Tango-ish · matches xterm default theme).
const PALETTE_16 = [
  '#000000', '#cd0000', '#00cd00', '#cdcd00',
  '#0000ee', '#cd00cd', '#00cdcd', '#e5e5e5',
  '#7f7f7f', '#ff0000', '#00ff00', '#ffff00',
  '#5c5cff', '#ff00ff', '#00ffff', '#ffffff',
];

// 256-color cube + grayscale ramp.
function palette256(idx: number): string {
  if (idx < 16) return PALETTE_16[idx]!;
  if (idx < 232) {
    // 6×6×6 cube starting at 16.
    const i = idx - 16;
    const r = Math.floor(i / 36);
    const g = Math.floor((i % 36) / 6);
    const b = i % 6;
    const map = (v: number): number => (v === 0 ? 0 : 55 + v * 40);
    return rgbHex(map(r), map(g), map(b));
  }
  // Grayscale 232-255.
  const v = 8 + (idx - 232) * 10;
  return rgbHex(v, v, v);
}

function rgbHex(r: number, g: number, b: number): string {
  const h = (n: number): string => n.toString(16).padStart(2, '0');
  return `#${h(r & 0xff)}${h(g & 0xff)}${h(b & 0xff)}`;
}

interface CellColors {
  fg: string | null;
  bg: string | null;
  bold: boolean;
  italic: boolean;
  underline: boolean;
}

const DEFAULT_FG = '#cccccc';
const DEFAULT_BG = '#000000';

function cellColors(cell: import('@xterm/headless').IBufferCell, inverse: boolean): CellColors {
  let fg: string | null = null;
  let bg: string | null = null;
  if (cell.isFgRGB()) {
    const c = cell.getFgColor();
    fg = rgbHex((c >> 16) & 0xff, (c >> 8) & 0xff, c & 0xff);
  } else if (cell.isFgPalette()) {
    fg = palette256(cell.getFgColor());
  }
  if (cell.isBgRGB()) {
    const c = cell.getBgColor();
    bg = rgbHex((c >> 16) & 0xff, (c >> 8) & 0xff, c & 0xff);
  } else if (cell.isBgPalette()) {
    bg = palette256(cell.getBgColor());
  }
  // Inverse / cursor cell — swap fg/bg, falling back to defaults so
  // the cell stays visible.
  const cellInverse = cell.isInverse() ? !inverse : inverse;
  if (cellInverse) {
    const tmp = fg ?? DEFAULT_FG;
    fg = bg ?? DEFAULT_BG;
    bg = tmp;
  }
  return {
    fg,
    bg,
    bold: cell.isBold() !== 0,
    italic: cell.isItalic() !== 0,
    underline: cell.isUnderline() !== 0,
  };
}

// ── SVG escape ──────────────────────────────────────────────────────

function svgEscape(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

// ── Renderer ────────────────────────────────────────────────────────

const CELL_W_BASE = 8;
const CELL_H_BASE = 16;

export interface TerminalLike {
  cols: number;
  rows: number;
  buffer: { active: import('@xterm/headless').IBuffer };
}

export interface RenderSvgOpts {
  scale?: number;
  /** Fallback fg color when cell has no explicit color. */
  defaultFg?: string;
  /** Fallback bg fill (whole-canvas <rect>). */
  defaultBg?: string;
  /** U21 — restrict render to row range (viewport-local · 0-indexed ·
   *  inclusive). Out-of-range clamped; invalid/empty → full viewport. */
  rowRange?: { start: number; end: number };
}

export function renderTerminalSvg(term: TerminalLike, opts: RenderSvgOpts = {}): {
  svg: string;
  cols: number;
  rows: number;
  width: number;
  height: number;
} {
  const scale = Math.max(1, Math.min(4, Math.floor(opts.scale ?? 2)));
  const cellW = CELL_W_BASE * scale;
  const cellH = CELL_H_BASE * scale;
  const cols = term.cols;
  const totalRows = term.rows;
  // Clamp row range — invalid/empty falls back to full viewport.
  const reqStart = opts.rowRange ? Math.floor(opts.rowRange.start) : 0;
  const reqEnd = opts.rowRange ? Math.floor(opts.rowRange.end) : totalRows - 1;
  const validRange = opts.rowRange && reqEnd >= reqStart;
  const startRow = validRange ? Math.max(0, Math.min(totalRows - 1, reqStart)) : 0;
  const endRow = validRange ? Math.max(0, Math.min(totalRows - 1, reqEnd)) : totalRows - 1;
  const renderRows = endRow - startRow + 1;
  const width = cols * cellW;
  const height = renderRows * cellH;
  const fontSize = cellH * 0.78; // monospace baseline-friendly ratio
  const baseY = cellH * 0.78;
  const fg = opts.defaultFg ?? DEFAULT_FG;
  const bg = opts.defaultBg ?? DEFAULT_BG;
  const active = term.buffer.active;
  const cellRef = active.getNullCell();
  const cursorX = active.cursorX;
  const cursorY = active.cursorY;

  const rectFrags: string[] = [];
  const textFrags: string[] = [];

  for (let y = startRow; y <= endRow; y++) {
    const line = active.getLine(active.viewportY + y);
    if (!line) continue;
    const renderY = (y - startRow) * cellH;
    for (let x = 0; x < cols; x++) {
      const cell = line.getCell(x, cellRef);
      if (!cell) continue;
      const w = cell.getWidth();
      if (w === 0) continue;
      const ch = cell.getChars() || ' ';
      const isCursor = y === cursorY && x === cursorX;
      const colors = cellColors(cell, isCursor);

      // Background rect: emit only when non-default. Cursor cell with
      // no explicit bg also gets a fill so the user sees the cursor.
      const cellW2 = cellW * Math.max(1, w);
      if (colors.bg) {
        rectFrags.push(
          `<rect x="${x * cellW}" y="${renderY}" width="${cellW2}" height="${cellH}" fill="${colors.bg}"/>`,
        );
      } else if (isCursor) {
        rectFrags.push(
          `<rect x="${x * cellW}" y="${renderY}" width="${cellW2}" height="${cellH}" fill="${fg}"/>`,
        );
      }

      // Glyph: skip blank for compactness.
      if (ch.trim().length === 0) continue;
      const textColor = colors.fg ?? (isCursor ? bg : fg);
      const weight = colors.bold ? ' font-weight="bold"' : '';
      const style = colors.italic ? ' font-style="italic"' : '';
      const deco = colors.underline ? ' text-decoration="underline"' : '';
      textFrags.push(
        `<text x="${x * cellW}" y="${renderY + baseY}" fill="${textColor}"${weight}${style}${deco}>${svgEscape(ch)}</text>`,
      );
    }
  }

  const svg = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" font-family="JetBrainsMono Nerd Font,JetBrains Mono,Menlo,Consolas,monospace" font-size="${fontSize.toFixed(1)}">`,
    `<rect width="${width}" height="${height}" fill="${bg}"/>`,
    ...rectFrags,
    ...textFrags,
    '</svg>',
  ].join('');

  return { svg, cols, rows: renderRows, width, height };
}

// ── PNG conversion via sharp ────────────────────────────────────────

let sharpModulePromise: Promise<typeof import('sharp')> | null = null;
async function loadSharp(): Promise<typeof import('sharp')> {
  if (!sharpModulePromise) {
    sharpModulePromise = import('sharp') as unknown as Promise<typeof import('sharp')>;
  }
  return sharpModulePromise;
}

export async function svgToPngBuffer(svg: string): Promise<Buffer> {
  const sharpMod = await loadSharp();
  const sharp = (sharpMod as unknown as { default?: typeof import('sharp') }).default
    ?? (sharpMod as unknown as typeof import('sharp'));
  return sharp(Buffer.from(svg, 'utf8')).png().toBuffer();
}
