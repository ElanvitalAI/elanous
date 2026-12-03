// ELN-ANSI-LOGO (CEO 12-04) — the eln TUI's first-screen logo: the V6 swirl mark and the «elanous» wordmark in
// half-block art with a brand gradient, beside version · model · cwd (the Codex/Antigravity first-screen form).
// Art, colours and glyphs live in eln-logo.json; this file only pairs pixels into cells and picks a colour level.
// The pixel grids are parsed once at import; a frame reuses the last rendered rows (no work per redraw, no I/O).
import logoData from './eln-logo.json' with { type: 'json' };

export type LogoColorMode = 'truecolor' | 'ansi256' | 'plain';
export type LogoTheme = 'dark' | 'light';
type Rgb = readonly [number, number, number];

interface Palette { readonly blade: Rgb[]; readonly spark: Rgb; readonly wordmark: Rgb[]; readonly title: Rgb; readonly info: Rgb }

export interface ElnLogoInput {
  readonly width: number;
  readonly availableRows: number;
  /** Build label, e.g. «0.4.5 · official». */
  readonly version: string;
  readonly model?: string | null;
  readonly cwd: string;
  readonly mode: LogoColorMode;
  readonly theme: LogoTheme;
}

/** NO_COLOR (non-empty) or no TTY → plain ASCII; COLORTERM truecolor/24bit → 24-bit; anything else → xterm-256. */
export function logoColorMode(env: NodeJS.ProcessEnv, isTTY: boolean): LogoColorMode {
  if (!isTTY) return 'plain';
  if (env.NO_COLOR !== undefined && env.NO_COLOR !== '') return 'plain';
  const colorterm = String(env.COLORTERM ?? '').toLowerCase();
  return colorterm === 'truecolor' || colorterm === '24bit' ? 'truecolor' : 'ansi256';
}

export function hexToRgb(hex: string): Rgb {
  const value = Number.parseInt(hex.replace('#', ''), 16);
  return [(value >> 16) & 0xff, (value >> 8) & 0xff, value & 0xff];
}

const CUBE = [0, 95, 135, 175, 215, 255];
const nearestCube = (channel: number): number => {
  let best = 0;
  for (let index = 1; index < CUBE.length; index++) if (Math.abs(CUBE[index]! - channel) < Math.abs(CUBE[best]! - channel)) best = index;
  return best;
};
const distance = (a: Rgb, b: Rgb): number => (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2 + (a[2] - b[2]) ** 2;

/** Nearest xterm-256 colour: the 6×6×6 cube (16–231) or the grey ramp (232–255), whichever is closer. */
export function rgbToAnsi256(rgb: Rgb): number {
  const [r, g, b] = [nearestCube(rgb[0]), nearestCube(rgb[1]), nearestCube(rgb[2])];
  const cube: Rgb = [CUBE[r]!, CUBE[g]!, CUBE[b]!];
  const greyStep = Math.max(0, Math.min(23, Math.round(((rgb[0] + rgb[1] + rgb[2]) / 3 - 8) / 10)));
  const greyLevel = 8 + 10 * greyStep;
  const grey: Rgb = [greyLevel, greyLevel, greyLevel];
  return distance(rgb, grey) < distance(rgb, cube) ? 232 + greyStep : 16 + 36 * r + 6 * g + b;
}

function lerp(stops: readonly Rgb[], t: number): Rgb {
  if (stops.length === 1) return stops[0]!;
  const scaled = Math.max(0, Math.min(1, t)) * (stops.length - 1);
  const index = Math.min(stops.length - 2, Math.floor(scaled));
  const local = scaled - index;
  const [a, b] = [stops[index]!, stops[index + 1]!];
  return [0, 1, 2].map((c) => Math.round(a[c]! + (b[c]! - a[c]!) * local)) as unknown as Rgb;
}

/** A gradient colour at t. xterm-256 snaps to the nearest declared stop: rounding each channel of a blend separately
 *  shifts the hue (a white→lavender blend lands on cyan 152), so 256-colour terminals get bands of the brand stops. */
function gradient(stops: readonly Rgb[], t: number, mode: LogoColorMode): Rgb {
  if (mode !== 'ansi256') return lerp(stops, t);
  return stops[Math.round(Math.max(0, Math.min(1, t)) * (stops.length - 1))]!;
}

const sgr = (rgb: Rgb, mode: LogoColorMode, layer: 38 | 48): string =>
  mode === 'truecolor' ? `${layer};2;${rgb[0]};${rgb[1]};${rgb[2]}` : `${layer};5;${rgbToAnsi256(rgb)}`;

const palette = (theme: LogoTheme): Palette => {
  const raw = logoData.palettes[theme];
  return { blade: raw.blade.map(hexToRgb), spark: hexToRgb(raw.spark), wordmark: raw.wordmark.map(hexToRgb),
    title: hexToRgb(raw.title), info: hexToRgb(raw.info) };
};

// Parsed once: the mark grid and the wordmark grid joined glyph by glyph.
const MARK: readonly string[] = logoData.mark.pixels;
const WORDMARK: readonly string[] = (() => {
  const glyphs = logoData.wordmark.glyphs as Record<string, string[]>;
  const letters = [...logoData.wordmark.text].map((letter) => glyphs[letter]!);
  const height = Math.max(...letters.map((glyph) => glyph.length));
  const gap = '.'.repeat(logoData.wordmark.letterGap);
  return Array.from({ length: height }, (_, row) => letters.map((glyph) => glyph[row] ?? '.'.repeat(glyph[0]!.length)).join(gap));
})();
const gridWidth = (grid: readonly string[]): number => Math.max(...grid.map((row) => row.length));
const MARK_WIDTH = gridWidth(MARK);
const MARK_ROWS = Math.ceil(MARK.length / 2);
const WORDMARK_WIDTH = gridWidth(WORDMARK);
const GAP = logoData.layout.columnGap;
/** The full logo (mark · gap · wordmark) needs this many columns. */
export const ELN_LOGO_FULL_WIDTH = MARK_WIDTH + GAP + WORDMARK_WIDTH;
export const ELN_LOGO_ROWS = MARK_ROWS;

type ColorOf = (x: number, y: number, pixel: string) => Rgb | null;

/** Pair rows of pixels into half-block cells; every row ends with a full reset. */
function paintGrid(grid: readonly string[], colorOf: ColorOf, mode: LogoColorMode): string[] {
  const width = gridWidth(grid);
  const plain = logoData.layout.plain;
  const rows: string[] = [];
  for (let y = 0; y < grid.length; y += 2) {
    let row = '';
    let current = '';
    for (let x = 0; x < width; x++) {
      const top = grid[y]?.[x] ?? '.';
      const bottom = grid[y + 1]?.[x] ?? '.';
      const tc = top === '.' ? null : colorOf(x, y, top);
      const bc = bottom === '.' ? null : colorOf(x, y + 1, bottom);
      if (mode === 'plain') {
        row += !tc && !bc ? ' ' : top === 'r' || bottom === 'r' ? plain.spark : tc && bc ? plain.both : tc ? plain.top : plain.bottom;
        continue;
      }
      let glyph = ' ';
      let style = '0';
      if (tc && bc) {
        const same = tc[0] === bc[0] && tc[1] === bc[1] && tc[2] === bc[2];
        glyph = same ? '█' : '▀';
        style = same ? `0;${sgr(tc, mode, 38)}` : `0;${sgr(tc, mode, 38)};${sgr(bc, mode, 48)}`;
      } else if (tc) {
        glyph = '▀'; style = `0;${sgr(tc, mode, 38)}`;
      } else if (bc) {
        glyph = '▄'; style = `0;${sgr(bc, mode, 38)}`;
      }
      if (style !== current) { row += `\x1b[${style}m`; current = style; }
      row += glyph;
    }
    rows.push(mode === 'plain' ? row : `${row}\x1b[0m`);
  }
  return rows;
}

const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
// Info text comes from the cwd and the model name: drop control bytes before it is drawn.
const cleanText = (text: string): string => text.replace(/[\x00-\x1f\x7f-\x9f]/g, '');
function fitCells(text: string, cells: number): string {
  if (cells <= 0) return '';
  if (Bun.stringWidth(text) <= cells) return text;
  let out = '';
  let used = 0;
  for (const { segment } of segmenter.segment(text)) {
    const width = Bun.stringWidth(segment);
    if (used + width > cells - 1) break;
    out += segment; used += width;
  }
  return `${out}…`;
}

const paintText = (text: string, rgb: Rgb, mode: LogoColorMode, bold = false): string =>
  mode === 'plain' || text === '' ? text : `\x1b[${bold ? '1;' : ''}${sgr(rgb, mode, 38)}m${text}\x1b[0m`;

// Rows the renderer produced: the TUI draws these as they are (they are already fitted and coloured).
const LOGO_ROWS = new Set<string>();
let memo: { key: string; lines: string[] } | null = null;

/** True for a row elnLogoLines produced — the log view passes it through without stripping its colour. */
export function isElnLogoRow(line: string): boolean {
  return LOGO_ROWS.has(line);
}

function remember(lines: string[]): string[] {
  if (LOGO_ROWS.size > 256) LOGO_ROWS.clear();
  for (const line of lines) LOGO_ROWS.add(line);
  return lines;
}

/**
 * The first-screen logo, sized to the room it gets:
 * - full (width ≥ ELN_LOGO_FULL_WIDTH, 7 rows): mark · wordmark over version · model · cwd;
 * - mark (7 rows, narrower): mark · «Elanous» · version · model · cwd (the agy form);
 * - compact (one row): «● Elanous <version> · <model> · <cwd>».
 */
export function elnLogoLines(input: ElnLogoInput): string[] {
  const width = Math.floor(input.width);
  const rows = Math.floor(input.availableRows);
  if (width <= 0 || rows <= 0) return [];
  const key = [width, rows, input.version, input.model ?? '', input.cwd, input.mode, input.theme].join('\u0000');
  if (memo?.key === key) return memo.lines;
  const lines = remember(buildLines(width, rows, input));
  memo = { key, lines };
  return lines;
}

function buildLines(width: number, rows: number, input: ElnLogoInput): string[] {
  const colors = palette(input.theme);
  const name = logoData.layout.productName;
  const version = cleanText(input.version);
  const model = cleanText(input.model ?? '');
  const cwd = cleanText(input.cwd);
  const infoWidth = width - MARK_WIDTH - GAP;
  if (rows < MARK_ROWS || infoWidth < 12) {
    const glyph = logoData.layout.compactGlyph;
    const text = fitCells([`${name} ${version}`.trim(), model, cwd].filter(Boolean).join(' · '), width - 2);
    if (width < 2 + Bun.stringWidth(name)) return [];
    const spark = input.mode === 'plain' ? logoData.layout.plain.spark : paintText(glyph, colors.spark, input.mode);
    return [`${spark} ${paintText(text, colors.title, input.mode, true)}`];
  }
  const markHeight = MARK.length;
  const mark = paintGrid(MARK, (x, y, pixel) => pixel === 'r'
    ? colors.spark
    : gradient(colors.blade, (x / MARK_WIDTH + y / markHeight) / 2, input.mode), input.mode);
  const info = (text: string): string => paintText(fitCells(text, infoWidth), colors.info, input.mode);
  let right: string[];
  if (width >= ELN_LOGO_FULL_WIDTH) {
    const wordmark = paintGrid(WORDMARK, (x) => gradient(colors.wordmark, x / Math.max(1, WORDMARK_WIDTH - 1), input.mode), input.mode);
    right = [...wordmark, info(version), info(model), info(cwd)].slice(0, MARK_ROWS);
  } else {
    right = [paintText(fitCells(name, infoWidth), colors.title, input.mode, true), info(version), info(model), info(cwd)];
  }
  const pad = ' '.repeat(GAP);
  return mark.map((cells, index) => {
    const tail = right[index] ?? '';
    return tail ? `${cells}${pad}${tail}` : cells;
  });
}
