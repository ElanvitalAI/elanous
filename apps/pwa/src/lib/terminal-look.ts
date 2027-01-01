// TERMINAL-LOOK — the one look all terminals of this device wear (내부 문서 `TERMINAL-LOOK`): taken from the person's Ghostty config by the
// desktop app, or chosen in Settings. Kept in the page's storage; no look = the terminal as it always was. Terminals subscribe by themselves
// (components/terminal/ghostty/terminal.ts), so no screen has to know of it.
import { asLook, between, GHOSTTY_DEFAULT_LOOK, isFontName, type GhosttyReading, type LeftOut, type TerminalLook } from '../../../../src/ghostty-look/look';
import { withTheme } from '../../../../src/ghostty-look/themes';
import { isThrough, wantThrough } from './terminal-through';
import { clampFontSize, publishTermFontSize, readTermFontSize } from './term-focus';

export const TERMINAL_LOOK_KEY = 'elanous.pwa.terminalLook.v1';

export interface KeptLook {
  readonly from: 'ghostty' | 'list';
  /** Read the Ghostty config again when it changes. */
  readonly follow: boolean;
  readonly light: TerminalLook;
  readonly dark: TerminalLook;
  /** What the person changed by hand on top. */
  readonly opacity: number | null;
  readonly font: string | null;
  /** The letter size to go back to. */
  readonly sizeBefore: number;
}

interface GhosttyBridge { read(follow: boolean): Promise<unknown>; onChange(callback: () => void): () => void; readonly showThrough?: boolean }
const bridge = (): GhosttyBridge | undefined => (typeof window === 'undefined' ? undefined : (window as { elanousGhostty?: GhosttyBridge }).elanousGhostty);
/** Is what is behind the window seen through the terminals now? `hasGlass`: can this window do it at all? */
export const canShowThrough = (): boolean => isThrough();
export const hasGlass = (): boolean => bridge()?.showThrough === true;

const storage = (): Storage | null => { try { return typeof window === 'undefined' ? null : window.localStorage; } catch { return null; } };
const LEFT_OUT = 500; // not-policy: as many as the reader names

export function asKept(raw: unknown): KeptLook | null {
  if (!raw || typeof raw !== 'object') return null;
  const o = raw as Record<string, unknown>, dark = asLook(o.dark), light = asLook(o.light);
  if (!dark || !light || (o.from !== 'ghostty' && o.from !== 'list')) return null;
  return { from: o.from, follow: o.from === 'ghostty' && o.follow === true, light, dark,
    opacity: typeof o.opacity === 'number' && Number.isFinite(o.opacity) ? between(o.opacity, 0, 1) : null,
    font: typeof o.font === 'string' && isFontName(o.font) ? o.font : null, sizeBefore: clampFontSize(Number(o.sizeBefore)) };
}
export function asReading(raw: unknown): GhosttyReading | null {
  const o = raw as Partial<GhosttyReading> | null, dark = asLook(o?.dark), light = asLook(o?.light);
  if (!o || !dark || !light) return null;
  const leftOut = (Array.isArray(o.leftOut) ? o.leftOut : []).filter((one: LeftOut) => typeof one?.key === 'string' && typeof one.line === 'number' && typeof one.why === 'string').slice(0, LEFT_OUT);
  return { found: o.found === true, files: Array.isArray(o.files) ? o.files.filter((name) => typeof name === 'string') : [], dark, light, leftOut };
}

let kept: KeptLook | null | undefined;
const listeners = new Set<() => void>();
const load = (): KeptLook | null => {
  if (kept === undefined) { try { kept = asKept(JSON.parse(storage()?.getItem(TERMINAL_LOOK_KEY) ?? 'null')); } catch { kept = null; } }
  return kept;
};
export const keptLook = (): KeptLook | null => load();

/** The side the computer shows now, with the hand-made changes on top. */
export function lookOf(from: KeptLook, darkSide: boolean): TerminalLook {
  const look = darkSide ? from.dark : from.light;
  return from.opacity === null && from.font === null ? look : { ...look, ...(from.opacity === null ? {} : { backgroundOpacity: from.opacity }),
    ...(from.font === null ? {} : { fontFamily: [from.font, ...look.fontFamily.filter((name) => name !== from.font)] }) };
}
// Ghostty's «light:…,dark:…» goes by the computer's side, not by the colours of one app.
const darkSide = (): MediaQueryList | undefined => (typeof window === 'undefined' ? undefined : window.matchMedia?.('(prefers-color-scheme: dark)'));
const now = (): TerminalLook | null => { const from = load(); return from && lookOf(from, darkSide()?.matches ?? true); };

let shown: { readonly from: KeptLook | null; readonly dark: boolean; readonly look: TerminalLook | null } | undefined;
/** The same object until something changes. */
export function terminalLook(): TerminalLook | null {
  const from = load(), dark = darkSide()?.matches ?? true;
  if (!shown || shown.from !== from || shown.dark !== dark) shown = { from, dark, look: now() };
  return shown.look;
}

/** The colours for the boxes around the terminals (they had fixed ones). */
function paintPage(): void {
  if (typeof document === 'undefined' || !document.documentElement?.style?.setProperty) return;
  const look = terminalLook(), { style } = document.documentElement;
  wantThrough(look?.backgroundOpacity ?? 1, tell);
  if (!look) { style.removeProperty('--term-bg'); style.removeProperty('--term-fg'); return; }
  const share = canShowThrough() ? look.backgroundOpacity : 1, byte = Math.round(share * 255).toString(16).padStart(2, '0'); // not-policy: one byte of a colour
  style.setProperty('--term-bg', share < 1 ? `${look.background}${byte}` : look.background);
  style.setProperty('--term-fg', look.foreground);
}

function tell(): void { paintPage(); for (const listener of [...listeners]) listener(); }

export function keepLook(next: KeptLook | null): void {
  kept = next;
  try { if (next) storage()?.setItem(TERMINAL_LOOK_KEY, JSON.stringify(next)); else storage()?.removeItem(TERMINAL_LOOK_KEY); } catch { /* a blocked storage: the look holds until the page closes */ }
  tell();
}

let wired = false;
/** Once per page: another window's choice, the computer's side, and the Ghostty config when it is followed. */
function wire(): void {
  if (wired || typeof window === 'undefined' || typeof window.addEventListener !== 'function') return;
  wired = true;
  window.addEventListener('storage', (event) => { if (event.key === TERMINAL_LOOK_KEY || event.key === null) { kept = undefined; tell(); } });
  darkSide()?.addEventListener?.('change', tell);
  const again = (): void => { if (load()?.follow) void readGhosttyAgain(); };
  bridge()?.onChange(again);
  window.addEventListener('focus', again);
  again();
  paintPage();
}

export function subscribeTerminalLook(listener: (look: TerminalLook | null) => void): () => void {
  wire();
  const heard = (): void => listener(terminalLook());
  listeners.add(heard);
  heard();
  return () => { listeners.delete(heard); };
}
/** For a screen that shows the choice itself. */
export function subscribeKeptLook(listener: () => void): () => void { wire(); listeners.add(listener); return () => { listeners.delete(listener); }; }

/** What the Ghostty config on this computer says; null = this page is not in the desktop app. */
export async function readGhosttyLook(follow = load()?.follow ?? false): Promise<GhosttyReading | null> {
  try { return asReading(await bridge()?.read(follow)); } catch { return null; }
}

const letterSize = (): number => readTermFontSize(storage(), typeof window !== 'undefined' && (window.matchMedia?.('(pointer: coarse)').matches ?? false));
export function wearGhostty(reading: GhosttyReading, follow: boolean): void {
  const before = load();
  keepLook({ from: 'ghostty', follow, light: reading.light, dark: reading.dark, opacity: null, font: null, sizeBefore: before?.sizeBefore ?? letterSize() });
  publishTermFontSize(reading.dark.fontSize);
}
async function readGhosttyAgain(): Promise<void> {
  const reading = await readGhosttyLook(true), before = load();
  // A config that is away for a moment (an editor replaces it) keeps the look as it is.
  if (!reading?.found || !before?.follow || JSON.stringify([before.light, before.dark]) === JSON.stringify([reading.light, reading.dark])) return;
  keepLook({ ...before, light: reading.light, dark: reading.dark });
  if (before.dark.fontSize !== reading.dark.fontSize) publishTermFontSize(reading.dark.fontSize);
}
export function followGhostty(follow: boolean): void {
  const before = load();
  if (before?.from !== 'ghostty') return;
  keepLook({ ...before, follow });
  if (follow) void readGhosttyAgain(); else void readGhosttyLook(false);
}

const EDGE = 8; // not-policy: a small edge around the letters for a look that names none
/** A theme of the list; what is not a colour stays as it is. */
export function chooseTheme(name: string): void {
  const before = load(), base: TerminalLook = before?.dark ?? { ...GHOSTTY_DEFAULT_LOOK, paddingX: [EDGE, EDGE], paddingY: [EDGE, EDGE] };
  const look = withTheme({ ...base, palette: {} }, name);
  keepLook({ from: 'list', follow: false, light: look, dark: look, opacity: before?.opacity ?? null, font: before?.font ?? null, sizeBefore: before?.sizeBefore ?? letterSize() });
}
export function chooseOpacity(share: number): void { const before = load(); if (before) keepLook({ ...before, opacity: between(share, 0, 1) }); }
/** '' = the font of the look. false = not a font name. */
export function chooseFont(name: string): boolean {
  const before = load(), font = name.trim();
  if (!before || (font && !isFontName(font))) return false;
  keepLook({ ...before, font: font || null });
  return true;
}
/** The terminal as it was before the first look. */
export function takeOffLook(): void {
  const before = load();
  if (!before) return;
  keepLook(null);
  void readGhosttyLook(false);
  publishTermFontSize(before.sizeBefore);
}
/** Tests only: a new page. */
export function forgetLook(): void { kept = undefined; shown = undefined; wired = false; }
