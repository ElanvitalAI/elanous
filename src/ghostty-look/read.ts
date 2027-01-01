// GHOSTTY-LOOK — reads a Ghostty config the way Ghostty does (its src/config/Config.zig, src/cli/args.zig, 1.4):
//   · one «key = value» a line; «#» starts a comment only at the start of a line; one pair of quotes around a value goes away
//   · an empty value sets the key back to its default; a key that may repeat (font-family, palette, font-feature) adds to what stands there
//   · the default files one after the other, then every `config-file` in the order they were named, each file once
//   · the theme first, then all of the person's own lines over it, wherever the `theme` line stands
// Nothing here opens a file: `read` is handed in (./places.ts). A line that is not understood never stops the rest; it is listed by its key.
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { parseColour, parsePaletteEntry } from './colours.js';
import { between, GHOSTTY_DEFAULT_LOOK, isFontName, isModifier, LOOK_LIMITS, type CellColour, type CursorShape, type GhosttyReading, type Hex, type LeftOut, type LeftOutWhy, type TerminalLook } from './look.js';
import { keySupport } from './support.js';
import { bundledTheme } from './themes.js';

export interface GhosttyPlaces {
  readonly home: string;
  /** The files Ghostty reads by itself, in its order. */
  readonly configs: readonly string[];
  /** Folders with theme files, the person's own first. */
  readonly themes: readonly string[];
  /** The font size Ghostty takes when the file names none. */
  readonly fontSize: number;
}
/** The text of a file; null = there is none; 'refused' = it is not a plain file, too big or not readable. */
export type ReadFile = (path: string) => string | null | 'refused';

export interface ConfigLine { readonly file: string; readonly line: number; readonly key: string; readonly value: string | null }

const LINE_MAX = 4096; // not-policy: Ghostty's own LineIterator.MAX_LINE_SIZE
const FILES_MAX = 32; // not-policy: a bound against a config that names files without end
const LEFT_OUT_MAX = 500; // not-policy: a bound for the list that goes to the page

const baseName = (path: string): string => path.split(/[\\/]/).pop() ?? path;
/** Only what looks like a key leaves this file: a line without «=» could be anything. */
const keyName = (key: string): string => (/^[a-z0-9-]{1,60}$/.test(key) ? key : '?');

export function readLines(text: string, file: string): ConfigLine[] {
  const out: ConfigLine[] = [];
  text.replace(/^\uFEFF/, '').split('\n').forEach((raw, index) => {
    const entry = raw.replace(/^[ \t\r]+|[ \t\r]+$/g, '');
    if (!entry || entry.startsWith('#')) return;
    const at = entry.indexOf('=');
    let value = at < 0 ? null : entry.slice(at + 1).replace(/^[ \t]+|[ \t]+$/g, '');
    if (value && value.length >= 2 && value.startsWith('"') && value.endsWith('"')) value = value.slice(1, -1);
    out.push({ file, line: index + 1, key: entry.length > LINE_MAX ? '?' : (at < 0 ? entry : entry.slice(0, at).replace(/[ \t]+$/, '')), value });
  });
  return out;
}

const bool = (value: string | null): boolean | undefined => (value === null || ['1', 't', 'T', 'true'].includes(value) ? true : ['0', 'f', 'F', 'false'].includes(value) ? false : undefined);
const number = (value: string | null): number | undefined => (value !== null && /^[+-]?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/i.test(value) ? Number(value) : undefined);
const cellColour = (value: string | null): CellColour | undefined => (value === 'cell-foreground' || value === 'cell-background' ? value : (value === null ? undefined : parseColour(value) ?? undefined));
const padding = (value: string | null): readonly [number, number] | undefined => {
  const parts = value?.split(',').map((part) => part.trim());
  if (!parts || parts.length > 2 || !parts.every((part) => /^\d{1,9}$/.test(part))) return undefined;
  const [a, b = a] = parts.map((part) => between(Number(part), 0, LOOK_LIMITS.padding));
  return [a!, b!];
};

type Draft = { -readonly [K in keyof TerminalLook]: TerminalLook[K] };
type Answer = undefined | LeftOutWhy;
/** One key: puts its value into the look, or says why it does not. `value` is never empty here. */
type Setter = (look: Draft, value: string | null) => Answer;
const set = <K extends keyof TerminalLook>(field: K, parse: (value: string | null) => TerminalLook[K] | undefined): Setter => (look, value) => {
  const parsed = parse(value);
  if (parsed === undefined) return 'bad-value';
  (look as Record<string, unknown>)[field] = parsed;
  return undefined;
};
const share = (value: string | null): number | undefined => { const n = number(value); return n === undefined ? undefined : between(n, 0, 1); };
const modifier = (value: string | null): string | undefined => (value !== null && isModifier(value) ? value : undefined);
const colour = (value: string | null): Hex | undefined => (value === null ? undefined : parseColour(value) ?? undefined);
const blur = (value: string | null): number | undefined => {
  const on = bool(value);
  if (on !== undefined) return on ? 20 : 0; // not-policy: Ghostty's own strength for «true»
  if (value === 'macos-glass-regular' || value === 'macos-glass-clear') return 20; // not-policy: the same; the glass itself is not there
  const n = number(value);
  return n !== undefined && Number.isInteger(n) && n >= 0 && n <= LOOK_LIMITS.blur ? n : undefined;
};
const old = (fields: Partial<Draft>): Setter => (look, value) => {
  const on = bool(value);
  if (on === undefined) return 'bad-value';
  if (on) Object.assign(look, fields);
  return undefined;
};

/** `calt` and `liga` switch the joined signs («=>»); a canvas can switch no other feature of a font. */
const fontFeature: Setter = (look, value) => {
  if (value === null) return 'bad-value';
  let other = false;
  for (const part of value.split(',')) {
    const found = /^([+-]?)\s*["']?([a-z0-9]{4})["']?\s*=?\s*(on|off|true|false|\d+)?$/i.exec(part.trim());
    if (!found) { other ||= part.trim() !== ''; continue; }
    const off = found[1] === '-' || /^(off|false|0)$/i.test(found[3] ?? '');
    if (found[2] === 'calt') look.ligatures = !off;
    else if (found[2] !== 'liga') other = true;
  }
  return other ? 'partly' : undefined;
};

const SETTERS: Readonly<Record<string, Setter>> = {
  background: set('background', colour),
  foreground: set('foreground', colour),
  palette: (look, value) => {
    const entry = value === null ? null : parsePaletteEntry(value);
    if (!entry) return 'bad-value';
    look.palette = { ...look.palette, [entry[0]]: entry[1] };
    return undefined;
  },
  'selection-foreground': set('selectionForeground', cellColour),
  'selection-background': set('selectionBackground', cellColour),
  'selection-invert-fg-bg': old({ selectionForeground: 'cell-background', selectionBackground: 'cell-foreground' }),
  'cursor-color': set('cursorColor', cellColour),
  'cursor-text': set('cursorText', cellColour),
  'cursor-invert-fg-bg': old({ cursorColor: 'cell-foreground', cursorText: 'cell-background' }),
  'cursor-opacity': set('cursorOpacity', share),
  'cursor-style': set('cursorShape', (value) => (['block', 'bar', 'underline', 'block_hollow'] as const).find((shape: CursorShape) => shape === value)),
  'minimum-contrast': set('minimumContrast', (value) => { const n = number(value); return n === undefined ? undefined : between(n, 1, LOOK_LIMITS.contrast); }),
  'faint-opacity': set('faintOpacity', share),
  'bold-color': set('boldColor', (value) => (value === 'bright' ? value : colour(value))),
  'bold-is-bright': old({ boldColor: 'bright' }),
  'font-family': (look, value) => {
    if (value === null || !isFontName(value) || look.fontFamily.length >= LOOK_LIMITS.fonts) return 'bad-value';
    look.fontFamily = [...look.fontFamily, value];
    return undefined;
  },
  'font-size': set('fontSize', (value) => { const n = number(value); return n === undefined || n <= 0 ? undefined : between(n, LOOK_LIMITS.fontMin, LOOK_LIMITS.fontMax); }),
  'font-feature': fontFeature,
  'adjust-cell-height': set('cellHeight', modifier),
  'adjust-cell-width': set('cellWidth', modifier),
  'window-padding-x': set('paddingX', padding),
  'window-padding-y': set('paddingY', padding),
  'background-opacity': set('backgroundOpacity', share),
  'background-opacity-cells': set('backgroundOpacityCells', bool),
  'background-blur': set('backgroundBlur', blur),
  'background-blur-radius': set('backgroundBlur', blur),
};
/** The part of the look an empty value sets back. */
const FIELD: Readonly<Record<string, keyof TerminalLook>> = {
  background: 'background', foreground: 'foreground', palette: 'palette', 'selection-foreground': 'selectionForeground', 'selection-background': 'selectionBackground',
  'cursor-color': 'cursorColor', 'cursor-text': 'cursorText', 'cursor-opacity': 'cursorOpacity', 'cursor-style': 'cursorShape', 'minimum-contrast': 'minimumContrast',
  'faint-opacity': 'faintOpacity', 'bold-color': 'boldColor', 'font-family': 'fontFamily', 'font-size': 'fontSize', 'font-feature': 'ligatures', 'adjust-cell-height': 'cellHeight',
  'adjust-cell-width': 'cellWidth', 'window-padding-x': 'paddingX', 'window-padding-y': 'paddingY', 'background-opacity': 'backgroundOpacity',
  'background-opacity-cells': 'backgroundOpacityCells', 'background-blur': 'backgroundBlur', 'background-blur-radius': 'backgroundBlur',
};

function applyLines(look: Draft, lines: readonly ConfigLine[], start: TerminalLook, leave: (line: ConfigLine, why: LeftOutWhy) => void): void {
  for (const line of lines) {
    const support = keySupport(line.key);
    if (line.key === 'theme' || line.key === 'config-file') continue;
    if (support !== 'yes' && support !== 'partly') { if (line.value !== '') leave(line, support); continue; }
    if (line.value === '') {
      const field = FIELD[line.key];
      if (field) (look as Record<string, unknown>)[field] = start[field];
      continue;
    }
    const why = SETTERS[line.key]?.(look, line.value);
    if (why) leave(line, why);
  }
}

/** «light:A,dark:B», or one name for both. null = the line is wrong. */
export function parseTheme(value: string): { readonly light: string; readonly dark: string } | null {
  const pair = value.includes(',') || value.includes('=') || (value.includes(':') && !/^[a-z]:[\\/]/i.test(value));
  if (!pair) return value.trim() ? { light: value.trim(), dark: value.trim() } : null;
  const names: { light?: string; dark?: string } = {};
  for (const part of value.split(',')) {
    const found = /^\s*(light|dark)\s*:\s*(.*?)\s*$/.exec(part);
    const name = found?.[2]?.replace(/^"(.*)"$/, '$1');
    if (!found || !name) return null;
    names[found[1] as 'light' | 'dark'] = name;
  }
  return names.light && names.dark ? { light: names.light, dark: names.dark } : null;
}

const expandTilde = (path: string, home: string): string => (path.startsWith('~/') ? join(home, path.slice(2)) : path);

/** What Ghostty would show on this computer, for its light and its dark side, and every line that is not taken over. */
export function readGhostty(places: GhosttyPlaces, read: ReadFile): GhosttyReading {
  const leftOut: LeftOut[] = [], lines: ConfigLine[] = [], files: string[] = [];
  const leave = (line: ConfigLine, why: LeftOutWhy): void => { if (leftOut.length < LEFT_OUT_MAX) leftOut.push({ file: line.file, line: line.line, key: keyName(line.key), why }); };
  /** `config-file` lines in the order they were named; an empty one forgets those before it. */
  let named: Array<{ readonly path: string; readonly optional: boolean; readonly by: ConfigLine }> = [];
  const take = (path: string, text: string): void => {
    files.push(baseName(path));
    const own = readLines(text, baseName(path));
    lines.push(...own);
    for (const line of own) {
      if (line.key !== 'config-file') continue;
      if (line.value === null) { leave(line, 'bad-value'); continue; }
      if (line.value === '') { named = []; continue; }
      const optional = line.value.startsWith('?');
      const target = expandTilde((optional ? line.value.slice(1) : line.value).replace(/^"(.*)"$/, '$1'), places.home);
      if (target) named.push({ path: isAbsolute(target) ? target : resolve(dirname(path), target), optional, by: line });
    }
  };
  for (const path of places.configs) { const text = read(path); if (text && text !== 'refused') take(path, text); }
  const found = files.length > 0;
  const seen = new Set<string>();
  for (let i = 0; i < named.length; i += 1) {
    const { path, optional, by } = named[i]!;
    if (seen.has(path)) { leave(by, 'file-loop'); continue; }
    seen.add(path);
    if (seen.size > FILES_MAX) { leave(by, 'file-refused'); break; }
    const text = read(path);
    if (text === null) { if (!optional) leave(by, 'file-missing'); } else if (text === 'refused') leave(by, 'file-refused'); else take(path, text);
  }

  const start: TerminalLook = { ...GHOSTTY_DEFAULT_LOOK, fontSize: places.fontSize };
  let theme: { light: string; dark: string } | null = null, themeLine: ConfigLine | null = null;
  for (const line of lines) {
    if (line.key !== 'theme') continue;
    if (line.value === '') { theme = null; continue; }
    const parsed = line.value === null ? null : parseTheme(line.value);
    if (parsed) { theme = parsed; themeLine = line; } else leave(line, 'bad-value');
  }
  const themeLines = (name: string): readonly ConfigLine[] => {
    const wanted = expandTilde(name, places.home);
    if (isAbsolute(wanted)) { const text = read(wanted); if (text !== null && text !== 'refused') return readLines(text, baseName(wanted)); } else if (!/[\\/]/.test(wanted)) {
      for (const folder of places.themes) { const text = read(join(folder, wanted)); if (text !== null && text !== 'refused') return readLines(text, wanted); }
      const ours = bundledTheme(wanted);
      if (ours) return readLines(ours, wanted);
    }
    if (themeLine) leave(themeLine, 'theme-missing');
    return [];
  };
  const side = (name: string | undefined, note: boolean): TerminalLook => {
    const look: Draft = { ...start };
    const own = name === undefined ? [] : themeLines(name);
    // The lines of a theme are not the person's: what a theme has besides the look is passed over without a word.
    applyLines(look, own, start, () => {});
    applyLines(look, lines, start, note ? leave : () => {});
    if (name !== undefined && own.length > 0) look.theme = baseName(name);
    return look;
  };
  const dark = side(theme?.dark, true);
  const light = !theme || theme.light === theme.dark ? dark : side(theme.light, false);
  return { found, files, light, dark, leftOut };
}
