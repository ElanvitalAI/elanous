// GHOSTTY-LOOK — how a terminal of the app looks, in the terms of a Ghostty config (내부 문서 `TERMINAL-LOOK`).
// Safe for the browser: the page keeps a look and draws with it; only ./read.ts and ./places.ts touch files.

export type Hex = `#${string}`;
/** A colour, or the colour of the cell it stands on. */
export type CellColour = Hex | 'cell-foreground' | 'cell-background';
export type CursorShape = 'block' | 'bar' | 'underline' | 'block_hollow';

export interface TerminalLook {
  /** The theme's name when there was one. */
  readonly theme: string | null;
  readonly background: Hex;
  readonly foreground: Hex;
  /** Only the entries that differ from the standard 256 colours, by index. */
  readonly palette: Readonly<Record<number, Hex>>;
  readonly cursorColor: CellColour | null;
  readonly cursorText: CellColour | null;
  readonly cursorShape: CursorShape;
  readonly cursorOpacity: number;
  /** null = the terminal's own two colours, swapped. */
  readonly selectionForeground: CellColour | null;
  readonly selectionBackground: CellColour | null;
  readonly boldColor: Hex | 'bright' | null;
  readonly minimumContrast: number;
  readonly faintOpacity: number;
  /** In order; the app's own font stands behind them. */
  readonly fontFamily: readonly string[];
  readonly fontSize: number;
  readonly ligatures: boolean;
  /** «20%» or «2» (pixels) added to the cell. */
  readonly cellHeight: string | null;
  readonly cellWidth: string | null;
  /** left, right · top, bottom, in pixels. */
  readonly paddingX: readonly [number, number];
  readonly paddingY: readonly [number, number];
  readonly backgroundOpacity: number;
  readonly backgroundOpacityCells: boolean;
  /** 0 = what is behind the window stays sharp. */
  readonly backgroundBlur: number;
}

/** What Ghostty shows with an empty config (src/config/Config.zig). */
export const GHOSTTY_DEFAULT_LOOK: TerminalLook = {
  theme: null, background: '#282c34', foreground: '#ffffff', palette: {}, cursorColor: null, cursorText: null, cursorShape: 'block', cursorOpacity: 1,
  selectionForeground: null, selectionBackground: null, boldColor: null, minimumContrast: 1, faintOpacity: 0.5, fontFamily: [], fontSize: 13, ligatures: true,
  cellHeight: null, cellWidth: null, paddingX: [2, 2], paddingY: [2, 2], backgroundOpacity: 1, backgroundOpacityCells: false, backgroundBlur: 0,
};

/** Why a line of the file is not taken over. */
export type LeftOutWhy = 'not-yet' | 'partly' | 'starts-programs' | 'clipboard' | 'own-app' | 'unknown' | 'bad-value' | 'theme-missing' | 'file-missing' | 'file-refused' | 'file-loop';
/** One line that is not taken over: the key, never its value (a value can hold a password or a path). */
export interface LeftOut {
  readonly file: string;
  readonly line: number;
  readonly key: string;
  readonly why: LeftOutWhy;
}

export interface GhosttyReading {
  readonly found: boolean;
  /** The file names, without their folders. */
  readonly files: readonly string[];
  readonly light: TerminalLook;
  readonly dark: TerminalLook;
  readonly leftOut: readonly LeftOut[];
}

const HEX = /^#[0-9a-f]{6}$/;
const MODIFIER = /^-?\d{1,4}(\.\d+)?%?$/;
export const LOOK_LIMITS = { fonts: 12, fontName: 80, padding: 200, fontMin: 4, fontMax: 72, contrast: 21, blur: 255 } as const; // not-policy: bounds of a drawable terminal, not an operating value
const FONT_NAME = /^[^"'\\;{}<>\u0000-\u001f\u007f]+$/;
export const isFontName = (name: string): boolean => name.length <= LOOK_LIMITS.fontName && FONT_NAME.test(name);
export const isModifier = (value: string): boolean => MODIFIER.test(value);
export const between = (value: number, low: number, high: number): number => Math.min(high, Math.max(low, value));

/** A look that came from outside (the page's storage, the app's bridge): every part is checked, a wrong one falls back. */
export function asLook(raw: unknown): TerminalLook | null {
  if (!raw || typeof raw !== 'object') return null;
  const o = raw as Record<string, unknown>, d = GHOSTTY_DEFAULT_LOOK;
  const hex = (v: unknown): v is Hex => typeof v === 'string' && HEX.test(v);
  if (!hex(o.background) || !hex(o.foreground)) return null;
  const cell = (v: unknown): CellColour | null => (hex(v) || v === 'cell-foreground' || v === 'cell-background' ? v : null);
  const num = (v: unknown, fallback: number, low: number, high: number): number => (typeof v === 'number' && Number.isFinite(v) ? between(v, low, high) : fallback);
  const pair = (v: unknown, fallback: readonly [number, number]): [number, number] => (Array.isArray(v)
    ? [num(v[0], fallback[0], 0, LOOK_LIMITS.padding), num(v[1], fallback[1], 0, LOOK_LIMITS.padding)] : [...fallback]);
  const palette: Record<number, Hex> = {};
  if (o.palette && typeof o.palette === 'object') for (const [key, value] of Object.entries(o.palette)) if (/^\d{1,3}$/.test(key) && Number(key) < 256 && hex(value)) palette[Number(key)] = value;
  return {
    theme: typeof o.theme === 'string' ? o.theme.slice(0, LOOK_LIMITS.fontName) : null,
    background: o.background, foreground: o.foreground, palette,
    cursorColor: cell(o.cursorColor), cursorText: cell(o.cursorText), cursorOpacity: num(o.cursorOpacity, d.cursorOpacity, 0, 1),
    cursorShape: (['block', 'bar', 'underline', 'block_hollow'] as const).find((shape) => shape === o.cursorShape) ?? d.cursorShape,
    selectionForeground: cell(o.selectionForeground), selectionBackground: cell(o.selectionBackground),
    boldColor: hex(o.boldColor) || o.boldColor === 'bright' ? o.boldColor : null,
    minimumContrast: num(o.minimumContrast, d.minimumContrast, 1, LOOK_LIMITS.contrast), faintOpacity: num(o.faintOpacity, d.faintOpacity, 0, 1),
    fontFamily: Array.isArray(o.fontFamily) ? o.fontFamily.filter((name): name is string => typeof name === 'string' && isFontName(name)).slice(0, LOOK_LIMITS.fonts) : [],
    fontSize: num(o.fontSize, d.fontSize, LOOK_LIMITS.fontMin, LOOK_LIMITS.fontMax), ligatures: o.ligatures !== false,
    cellHeight: typeof o.cellHeight === 'string' && isModifier(o.cellHeight) ? o.cellHeight : null,
    cellWidth: typeof o.cellWidth === 'string' && isModifier(o.cellWidth) ? o.cellWidth : null,
    paddingX: pair(o.paddingX, d.paddingX), paddingY: pair(o.paddingY, d.paddingY),
    backgroundOpacity: num(o.backgroundOpacity, d.backgroundOpacity, 0, 1), backgroundOpacityCells: o.backgroundOpacityCells === true,
    backgroundBlur: num(o.backgroundBlur, 0, 0, LOOK_LIMITS.blur),
  };
}
