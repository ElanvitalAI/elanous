// DESKTOP-SIDE-HIDE (polish goal · 대표 12-08) — in each mode (Chat · Terminal) the left side (the session / conversation
// list) and the right side hide and come back on their own. Terminal mode's right side = the right column (the short
// conversation on top · the native side panel below); Chat mode's right side = the native side panel (Browser · Files ·
// Work) the desktop main lays beside the app. Hiding never unmounts anything: the list, the conversation and every cell
// stay mounted (a running PTY keeps its terminal), and the native views only leave the screen (the browser's tabs, history
// and sign-in stay). Both hidden = the centre takes the whole width.
//
// The wire to the desktop main is the existing «[desktop-mode-panel] …» console line (apps/desktop/src/right-panel.ts):
// `hidden` = the side panel leaves the screen · `<x>,<y>,<w>,<h>` = dock it there (Terminal mode) · `reset` = its own place
// (Chat mode). An older main ignores `hidden` (its side panel stays — nothing is lost).
// Pure rules; the memory key is graphs/policies/desktop-modes.yaml `modes.sides_storage_key` (one entry per mode).
import { parse } from 'yaml';
import layoutPack from '../../../../graphs/policies/desktop-modes.yaml';
import type { DesktopSpace } from './desktop-space';

export type DesktopSide = 'left' | 'right';
/** true = shown. */
export interface DesktopSides { readonly left: boolean; readonly right: boolean }
type StorageLike = Pick<Storage, 'getItem' | 'setItem'>;

const pack = (typeof layoutPack === 'string' ? parse(layoutPack) : layoutPack) as { modes?: { sides_storage_key?: unknown; terminal?: { browser_host?: unknown } } };
const key = pack.modes?.sides_storage_key;
if (typeof key !== 'string' || !key) throw new Error('desktop-layout policy: modes.sides_storage_key must be a non-empty string');
export const DESKTOP_SIDES_STORAGE_KEY: string = key;

/** Where a browser opens from inside a mode: the right side place, or a centre cell. */
export type BrowserOpenHost = 'side' | 'cell';
/**
 * DESKTOP-TERMINAL-MODE-BROWSER-SIDE — `modes.terminal.browser_host` (side | cell), clamped: anything else (or absent) =
 * side, the 대표 12-08 default.
 */
export function terminalBrowserHost(value: unknown = pack.modes?.terminal?.browser_host): BrowserOpenHost {
  return value === 'cell' ? 'cell' : 'side';
}

/** The page's event to flip one side (the desktop menu «View › Show or Hide … Side» sends it): detail `{ side }` (flip) or `{ side, shown }` (set). */
export const DESKTOP_SIDE_EVENT = 'elanous:desktop-side';
/** The console line prefix the desktop main reads (apps/desktop/src/right-panel.ts appConsole). */
export const DESKTOP_MODE_PANEL_LINE = '[desktop-mode-panel]';

export const BOTH_SIDES_SHOWN: DesktopSides = { left: true, right: true };

function storageKey(mode: DesktopSpace): string { return `${DESKTOP_SIDES_STORAGE_KEY}:${mode}`; }

export function loadDesktopSides(storage: StorageLike | null, mode: DesktopSpace): DesktopSides {
  try {
    const raw = storage?.getItem(storageKey(mode));
    if (!raw) return BOTH_SIDES_SHOWN;
    const value = JSON.parse(raw) as { left?: unknown; right?: unknown };
    return { left: value.left !== false, right: value.right !== false };
  } catch { return BOTH_SIDES_SHOWN; }
}

export function saveDesktopSides(storage: StorageLike | null, mode: DesktopSpace, sides: DesktopSides): void {
  try { storage?.setItem(storageKey(mode), JSON.stringify(sides)); } catch { /* the sides still apply this session */ }
}

/**
 * BROWSER-BESIDE-COMES-BACK — what the person opened beside the work since the app started: in Simple view each mode's right side, and the
 * right side a narrow window folds. It lives as long as the window (sessionStorage), so a new start of the app begins without it.
 */
export interface OpenBeside { readonly simple: Readonly<Record<DesktopSpace, boolean>>; readonly narrow: boolean }
const OPEN_BESIDE_KEY = `${DESKTOP_SIDES_STORAGE_KEY}:beside`;

export function loadOpenBeside(storage: StorageLike | null | undefined): OpenBeside {
  try {
    const value = JSON.parse(storage?.getItem(OPEN_BESIDE_KEY) ?? 'null') as { simple?: { chat?: unknown; terminal?: unknown }; narrow?: unknown } | null;
    return { simple: { chat: value?.simple?.chat === true, terminal: value?.simple?.terminal === true }, narrow: value?.narrow === true };
  } catch { return { simple: { chat: false, terminal: false }, narrow: false }; }
}

export function saveOpenBeside(storage: StorageLike | null | undefined, change: Partial<OpenBeside>): void {
  try { storage?.setItem(OPEN_BESIDE_KEY, JSON.stringify({ ...loadOpenBeside(storage), ...change })); } catch { /* it still stands until the page goes away */ }
}

export function toggleDesktopSide(sides: DesktopSides, side: DesktopSide): DesktopSides {
  return side === 'left' ? { ...sides, left: !sides.left } : { ...sides, right: !sides.right };
}

/** The event's detail: `{ side }` = flip it · `{ side, shown }` = set it. */
export function desktopSideEntry(detail: unknown): { readonly side: DesktopSide; readonly shown?: boolean } | null {
  const value = detail as { side?: unknown; shown?: unknown } | null | undefined;
  const side = value?.side;
  if (side !== 'left' && side !== 'right') return null;
  return typeof value?.shown === 'boolean' ? { side, shown: value.shown } : { side };
}

/** Apply one side event: flip, or set when it says `shown`. */
export function applyDesktopSide(sides: DesktopSides, entry: { readonly side: DesktopSide; readonly shown?: boolean }): DesktopSides {
  if (entry.shown === undefined) return toggleDesktopSide(sides, entry.side);
  return sides[entry.side] === entry.shown ? sides : { ...sides, [entry.side]: entry.shown };
}

/**
 * What the desktop main's side panel should do: `hidden` (off screen) · `dock` (at the page's right-bottom box, Terminal
 * mode) · `reset` (its own place beside the app, Chat mode).
 */
export type SidePanelWire = 'hidden' | 'dock' | 'reset';

export function sidePanelWire(mode: DesktopSpace, sides: DesktopSides, browserFull = false): SidePanelWire {
  // DESKTOP-BROWSER-FULL — the browser is a whole page: nothing stands beside it. Going back to the mode brings its side window back.
  if (browserFull || !sides.right) return 'hidden';
  return mode === 'terminal' ? 'dock' : 'reset';
}

/** Terminal mode in a window with no room for the conversation beside the cells (0 = not measured yet). */
export function foldsRightSide(mode: DesktopSpace, windowPx: number, foldPx: number): boolean {
  return mode === 'terminal' && windowPx > 0 && windowPx < foldPx;
}

/**
 * The sides as this window shows them. In Terminal mode a window narrower than `foldPx` has no room for the conversation beside the
 * cells: its right side is folded until the person opens it here (`openHere`), and then the left list gives its room, so the cells are never
 * squeezed to a strip. One side at a time there; what the person saved for the mode is not changed by that.
 */
export function sidesInWindow(mode: DesktopSpace, saved: DesktopSides, windowPx: number, foldPx: number, openHere: boolean): DesktopSides {
  if (!foldsRightSide(mode, windowPx, foldPx) || !saved.right) return saved;
  return openHere ? { left: false, right: true } : { ...saved, right: false };
}

/**
 * The window's columns for a mode and its sides (the ratios are graphs/policies/desktop-layout.yaml `modes.*`): Terminal
 * mode = centre cells | right column (conversation over the side panel) — the right column hidden gives the centre 100%;
 * Chat mode = the conversation alone (its right side is the native panel, laid out by the desktop main).
 * `panelEmpty` = nothing is open in the side panel: it keeps its tab line, and the conversation takes the rest of the column.
 */
export function desktopSidesGrid(mode: DesktopSpace, sides: DesktopSides, ratios: { readonly rightWidthRatio: number; readonly rightMinWidthPx: number; readonly chatHeightRatio: number; readonly chatMinHeightPx: number; readonly chatMaxHeightRatio: number; readonly panelTabLinePx: number }, panelEmpty = false) {
  const right = `max(${ratios.rightWidthRatio * 100}%, ${ratios.rightMinWidthPx}px)`;
  const chat = `clamp(${ratios.chatHeightRatio * 100}%, ${ratios.chatMinHeightPx}px, ${ratios.chatMaxHeightRatio * 100}%)`;
  if (mode === 'chat') return { columns: '0% 100%', rows: '100% 0%', rightColumn: false } as const;
  if (!sides.right) return { columns: '100% 0%', rows: '100% 0%', rightColumn: false } as const;
  if (panelEmpty) return { columns: `calc(100% - ${right}) ${right}`, rows: `calc(100% - ${ratios.panelTabLinePx}px) ${ratios.panelTabLinePx}px`, rightColumn: true } as const;
  return { columns: `calc(100% - ${right}) ${right}`, rows: `${chat} calc(100% - ${chat})`, rightColumn: true } as const;
}
