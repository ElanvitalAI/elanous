// DESKTOP-PANELS-LAYOUT (대표 12-03 23:52 «가운데 공간은 채팅 공간으로도 쓰고 스플릿해서 터미널을 열 수 있도록») — the center of the
// desktop window: the chat, and on «Split terminal» a real PTY below (or beside) it in the project's folder. Pure rules here;
// CenterTerminalSplit.tsx renders them. Numbers = graphs/policies/desktop-panels-layout.yaml `center.terminal` (the same file
// the Electron main reads for the right panel). A malformed pack throws, naming the field.

import { parse } from 'yaml';
import centerPack from '../../../../graphs/policies/desktop-panels-layout.yaml';
import { newSplitTerminalId } from '@/components/terminal/pane-split-state';

export type CenterTerminalPlacement = 'bottom' | 'right';

export interface CenterTerminalPolicy {
  readonly defaultPlacement: CenterTerminalPlacement;
  readonly ratio: number;
  readonly minChatPx: number;
  readonly minTerminalPx: number;
  readonly dividerPx: number;
  readonly storageKey: string;
}

export interface CenterTerminalState {
  readonly open: boolean;
  readonly placement: CenterTerminalPlacement;
  /** Share of the center the terminal takes (0..1). */
  readonly ratio: number;
  /** The PTY this project's split shows; kept while closed-by-hide so a reload re-attaches. Null = none yet. */
  readonly terminalId: string | null;
}

const positiveInt = (value: unknown, field: string): number => {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1) throw new Error(`desktop-panels-layout: ${field} must be a positive integer`);
  return value;
};

/** The pack as the bundler hands it over: webpack gives the YAML text (asset/source), bun test the parsed object. */
export function parseCenterTerminalPolicy(raw: unknown): CenterTerminalPolicy {
  const doc = (typeof raw === 'string' ? parse(raw) : raw) as { version?: unknown; center?: { terminal?: Record<string, unknown> } } | null;
  if (!doc || typeof doc !== 'object' || doc.version !== 1) throw new Error('desktop-panels-layout: version must be 1');
  const t = doc.center?.terminal;
  if (!t || typeof t !== 'object') throw new Error('desktop-panels-layout: center.terminal must be a map');
  const placement = t.default_placement;
  if (placement !== 'bottom' && placement !== 'right') throw new Error('desktop-panels-layout: center.terminal.default_placement must be bottom or right');
  const ratio = t.ratio;
  if (typeof ratio !== 'number' || !(ratio > 0 && ratio < 1)) throw new Error('desktop-panels-layout: center.terminal.ratio must be between 0 and 1');
  if (typeof t.storage_key !== 'string' || !t.storage_key) throw new Error('desktop-panels-layout: center.terminal.storage_key must be a name');
  return {
    defaultPlacement: placement,
    ratio,
    minChatPx: positiveInt(t.min_chat_px, 'center.terminal.min_chat_px'),
    minTerminalPx: positiveInt(t.min_terminal_px, 'center.terminal.min_terminal_px'),
    dividerPx: positiveInt(t.divider_px, 'center.terminal.divider_px'),
    storageKey: t.storage_key,
  };
}

let cached: CenterTerminalPolicy | null = null;
/** The repo's policy (parsed once). */
export function centerTerminalPolicy(): CenterTerminalPolicy {
  cached ??= parseCenterTerminalPolicy(centerPack);
  return cached;
}

export function defaultCenterTerminalState(policy: CenterTerminalPolicy): CenterTerminalState {
  return { open: false, placement: policy.defaultPlacement, ratio: policy.ratio, terminalId: null };
}

/** localStorage key of one project's split (`none` = a chat without a project). */
export function centerTerminalStorageKey(policy: CenterTerminalPolicy, projectId: string | null): string {
  return `${policy.storageKey}.${projectId && projectId.trim() ? projectId.trim() : 'none'}`;
}

type StorageLike = Pick<Storage, 'getItem' | 'setItem'>;

/** A stored value that does not read back (bad JSON, wrong shapes) falls back field by field to the defaults. */
export function readCenterTerminalState(text: string | null, policy: CenterTerminalPolicy): CenterTerminalState {
  const fallback = defaultCenterTerminalState(policy);
  if (!text) return fallback;
  let raw: unknown;
  try { raw = JSON.parse(text); } catch { return fallback; }
  if (!raw || typeof raw !== 'object') return fallback;
  const r = raw as Record<string, unknown>;
  return {
    open: typeof r.open === 'boolean' ? r.open : fallback.open,
    placement: r.placement === 'bottom' || r.placement === 'right' ? r.placement : fallback.placement,
    ratio: typeof r.ratio === 'number' && r.ratio > 0 && r.ratio < 1 ? r.ratio : fallback.ratio,
    terminalId: typeof r.terminalId === 'string' && /^[\w.-]{1,128}$/.test(r.terminalId) ? r.terminalId : null,
  };
}

export function loadCenterTerminalState(storage: StorageLike | null, policy: CenterTerminalPolicy, projectId: string | null): CenterTerminalState {
  let text: string | null = null;
  try { text = storage?.getItem(centerTerminalStorageKey(policy, projectId)) ?? null; } catch { text = null; }
  return readCenterTerminalState(text, policy);
}

export function saveCenterTerminalState(storage: StorageLike | null, policy: CenterTerminalPolicy, projectId: string | null, state: CenterTerminalState): void {
  try { storage?.setItem(centerTerminalStorageKey(policy, projectId), JSON.stringify(state)); } catch { /* the layout still applies; only the memory is lost */ }
}

/**
 * The terminal's share after a drag (or a window resize): both sides keep their minimum. When the center is too small for
 * both minimums the chat wins (it is the center's main use) and the terminal keeps what is left.
 */
export function clampTerminalRatio(ratio: number, containerPx: number, policy: Pick<CenterTerminalPolicy, 'minChatPx' | 'minTerminalPx' | 'dividerPx'>): number {
  const usable = containerPx - policy.dividerPx;
  if (!(usable > 0)) return Number.isFinite(ratio) ? Math.min(1, Math.max(0, ratio)) : 0;
  let terminal = Math.round(usable * (Number.isFinite(ratio) ? ratio : 0));
  const maxTerminal = usable - policy.minChatPx;
  if (terminal > maxTerminal) terminal = maxTerminal;
  if (terminal < policy.minTerminalPx) terminal = Math.min(policy.minTerminalPx, Math.max(0, usable - policy.minChatPx));
  if (terminal < 0) terminal = 0;
  return terminal / usable;
}

/** The terminal's share for a pointer at `pointerPx` from the container's start (top for bottom, left for right). */
export function ratioFromPointer(pointerPx: number, containerPx: number, policy: Pick<CenterTerminalPolicy, 'minChatPx' | 'minTerminalPx' | 'dividerPx'>): number {
  const usable = containerPx - policy.dividerPx;
  if (!(usable > 0)) return 0;
  const chat = pointerPx - policy.dividerPx / 2;
  return clampTerminalRatio((usable - chat) / usable, containerPx, policy);
}

/** The id of a fresh center shell: a split-off shell (never a terminal tab — TerminalTabs skips the `split-` prefix). */
export function newCenterTerminalId(now: number, random: number): string {
  return newSplitTerminalId(now, random);
}

/** The keyboard toggle: Ctrl+` everywhere, ⌘J on macOS. */
export function isCenterTerminalToggleKey(event: Pick<KeyboardEvent, 'key' | 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey'>, isMac: boolean): boolean {
  if (event.altKey || event.shiftKey) return false;
  if (event.ctrlKey && !event.metaKey && (event.key === '`' || event.key === 'Dead')) return true;
  return isMac && event.metaKey && !event.ctrlKey && (event.key === 'j' || event.key === 'J');
}

/** window event the desktop app's main process dispatches (webContents.executeJavaScript) to drive the split. */
export const CENTER_TERMINAL_EVENT = 'elanous:center-terminal';
export type CenterTerminalAction = 'toggle' | 'open' | 'close';
export function parseCenterTerminalAction(detail: unknown): CenterTerminalAction | null {
  const action = detail && typeof detail === 'object' ? (detail as { action?: unknown }).action : undefined;
  return action === 'toggle' || action === 'open' || action === 'close' ? action : null;
}

/**
 * Apply a gesture. Opening without a terminal mints one. `toggle` off only hides the split (the shell keeps running and comes
 * back on the next toggle); `close` forgets the terminal — the caller destroys its PTY.
 */
export function applyCenterTerminalAction(state: CenterTerminalState, action: CenterTerminalAction, mintId: () => string): CenterTerminalState {
  if (action === 'close') return { ...state, open: false, terminalId: null };
  const open = action === 'toggle' ? !state.open : true;
  if (open) return { ...state, open: true, terminalId: state.terminalId ?? mintId() };
  return { ...state, open: false };
}

/** The last path segment of a POSIX folder (the terminal header title). */
export function folderBasename(path: string | null | undefined): string {
  if (!path) return '';
  const parts = path.split('/').filter(Boolean);
  return parts.at(-1) ?? '/';
}
