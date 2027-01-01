// TERMINAL-LOOK — how a cell is painted when the person chose a look (내부 문서 `TERMINAL-LOOK`). The rules are Ghostty's own
// (src/renderer/generic.zig, shaders/glsl/common.glsl, cell.zig, 1.4): what is selected, which text gets more contrast, how faint text is mixed.
import type { CellColour, TerminalLook } from '../../../../../../src/ghostty-look/look';
import type { GhosttyCell, GhosttyColor, GhosttySnapshot } from './core';

export interface GridSelection { readonly start: { readonly col: number; readonly row: number }; readonly end: { readonly col: number; readonly row: number } }
export interface FramePaint {
  readonly look: TerminalLook;
  readonly selection: GridSelection | null;
  readonly focused: boolean;
  /** 1 = solid. Below it the page behind the canvas shows through, already in the background colour. */
  readonly opacity: number;
}

export const colourOf = (hex: string): GhosttyColor => ({ r: parseInt(hex.slice(1, 3), 16), g: parseInt(hex.slice(3, 5), 16), b: parseInt(hex.slice(5, 7), 16) });
const WHITE: GhosttyColor = { r: 255, g: 255, b: 255 }, BLACK: GhosttyColor = { r: 0, g: 0, b: 0 };

const linear = Float64Array.from({ length: 256 }, (_, n) => { const v = n / 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }); // not-policy: sRGB (WCAG 2.0)
const light = (c: GhosttyColor): number => 0.2126 * linear[c.r]! + 0.7152 * linear[c.g]! + 0.0722 * linear[c.b]! + 0.05; // not-policy: WCAG 2.0 relative luminance
export const contrast = (a: GhosttyColor, b: GhosttyColor): number => { const x = light(a), y = light(b); return Math.max(x, y) / Math.min(x, y); };

/** Lines, blocks and the slanted ends of a prompt keep their colour: they have to meet the background beside them. */
const isDrawing = (text: string): boolean => {
  const c = text.codePointAt(0) ?? 0;
  return (c >= 0x2500 && c <= 0x259f) || (c >= 0xe0b0 && c <= 0xe0d7) || (c >= 0x1fb00 && c <= 0x1fbff) || (c >= 0x1cc00 && c <= 0x1cebf);
};
/** `text` if it can be read on `under`, or else black or white, whichever can. */
export function readable(text: GhosttyColor, under: GhosttyColor, least: number): GhosttyColor {
  if (least <= 1 || contrast(text, under) >= least) return text;
  return contrast(WHITE, under) > contrast(BLACK, under) ? WHITE : BLACK;
}

export const isSelected = (selection: GridSelection | null, x: number, y: number): boolean => selection !== null
  && (y > selection.start.row || (y === selection.start.row && x >= selection.start.col)) && (y < selection.end.row || (y === selection.end.row && x <= selection.end.col));
const ofCell = (colour: CellColour, cell: GhosttyCell): GhosttyColor => (colour === 'cell-foreground' ? cell.foreground : colour === 'cell-background' ? cell.background : colourOf(colour));

export interface CellPaint { readonly text: GhosttyColor; readonly textOpacity: number; readonly back: GhosttyColor | null; readonly backOpacity: number }
/** The two colours of one cell. `back` null = the terminal's own background shows. */
export function paintCell(cell: GhosttyCell, x: number, y: number, snapshot: GhosttySnapshot, paint: FramePaint): CellPaint {
  const { look } = paint;
  let text = cell.foreground, back: GhosttyColor | null = cell.background, backOpacity = 1;
  if (isSelected(paint.selection, x, y)) {
    back = look.selectionBackground ? ofCell(look.selectionBackground, cell) : snapshot.foreground;
    text = look.selectionForeground ? ofCell(look.selectionForeground, cell) : snapshot.background;
  } else if (!cell.inverse) {
    if (!cell.ownBackground) back = null;
    else if (look.backgroundOpacityCells) backOpacity = paint.opacity;
  }
  if (!isDrawing(cell.text)) text = readable(text, back ?? snapshot.background, look.minimumContrast);
  return { text, textOpacity: cell.faint ? look.faintOpacity : 1, back, backOpacity };
}

export function cursorPaint(snapshot: GhosttySnapshot, cell: GhosttyCell | undefined, look: TerminalLook): { readonly colour: GhosttyColor; readonly text: GhosttyColor } {
  const own = (colour: CellColour | null, fallback: GhosttyColor): GhosttyColor => (colour === null ? fallback : cell ? ofCell(colour, cell) : (colour === 'cell-foreground' ? snapshot.foreground : colour === 'cell-background' ? snapshot.background : colourOf(colour)));
  return { colour: snapshot.cursorColor ?? own(look.cursorColor, snapshot.foreground), text: own(look.cursorText, snapshot.background) };
}

/** Signs that programming fonts join («=>», «!==», «|>»). */
const JOINS = /^[-=<>!&|+*/:;.?~^#%$_@\\[\]{}()w]$/;
export const joins = (cell: GhosttyCell | undefined): boolean => cell !== undefined && cell.wide === 0 && JOINS.test(cell.text);

/** «20%» or «2» pixels more. */
export function adjusted(size: number, by: string | null): number {
  if (!by) return size;
  const n = parseFloat(by);
  return Math.max(1, Math.round(by.endsWith('%') ? size * (1 + n / 100) : size + n));
}
