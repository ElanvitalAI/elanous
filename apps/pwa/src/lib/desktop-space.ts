import { parse } from 'yaml';
import modesPack from '../../../../graphs/policies/desktop-modes.yaml';
import panelsPack from '../../../../graphs/policies/desktop-panels-layout.yaml';

export type DesktopSpace = 'chat' | 'terminal';
type StorageLike = Pick<Storage, 'getItem' | 'setItem'>;

function isSpace(value: unknown): value is DesktopSpace {
  return value === 'chat' || value === 'terminal';
}

const pack = (typeof modesPack === 'string' ? parse(modesPack) : modesPack) as {
  modes?: { default?: unknown; storage_key?: unknown; toggle_key?: unknown; transition_ms?: unknown; chat_height_ratio?: unknown; chat_min_height_px?: unknown; chat_max_height_ratio?: unknown; right_width_ratio?: unknown; right_min_width_px?: unknown; right_fold_window_px?: unknown };
};
const config = pack.modes;
const tabLine = ((typeof panelsPack === 'string' ? parse(panelsPack) : panelsPack) as { right?: { strip_height_px?: unknown } }).right?.strip_height_px;
function isRatio(value: unknown): value is number {
  return typeof value === 'number' && value > 0 && value < 1;
}
if (!isSpace(config?.default) || typeof config.storage_key !== 'string' || !config.storage_key
  || !isRatio(config.chat_height_ratio) || !isRatio(config.chat_max_height_ratio) || typeof config.chat_min_height_px !== 'number' || !(config.chat_min_height_px > 0) || !isRatio(config.right_width_ratio)
  || typeof config.right_min_width_px !== 'number' || !(config.right_min_width_px > 0) || typeof config.right_fold_window_px !== 'number' || !(config.right_fold_window_px > 0)
  || typeof config.transition_ms !== 'number' || !Number.isFinite(config.transition_ms) || config.transition_ms < 0
  || typeof config.toggle_key !== 'string' || !config.toggle_key.startsWith('Ctrl+') || !config.toggle_key.slice('Ctrl+'.length)) {
  throw new Error('desktop-layout policy: invalid modes configuration');
}
if (typeof tabLine !== 'number' || !(tabLine > 0)) throw new Error('desktop-panels-layout: right.strip_height_px must be a number above 0');

export const desktopSpacePolicy = {
  transitionMs: config.transition_ms,
  chatHeightRatio: config.chat_height_ratio,
  chatMinHeightPx: config.chat_min_height_px,
  chatMaxHeightRatio: config.chat_max_height_ratio,
  /** The side panel's own tab line; the desktop draws it (the same number in the same file). */
  panelTabLinePx: tabLine,
  rightWidthRatio: config.right_width_ratio,
  rightMinWidthPx: config.right_min_width_px,
  rightFoldWindowPx: config.right_fold_window_px,
  defaultSpace: config.default,
  storageKey: config.storage_key,
  toggleKey: config.toggle_key,
};

export const FOCUS_CELL_EVENT = 'elanous:focus-cell';

function spaceKey(projectId: string | null): string {
  return projectId === null ? desktopSpacePolicy.storageKey : `${desktopSpacePolicy.storageKey}:${projectId}`;
}

export function loadDesktopSpace(storage: StorageLike | null, projectId: string | null): DesktopSpace {
  try {
    const value = storage?.getItem(spaceKey(projectId));
    if (isSpace(value)) return value;
  } catch { /* Use the policy default when storage is unavailable. */ }
  return desktopSpacePolicy.defaultSpace;
}

export function saveDesktopSpace(storage: StorageLike | null, projectId: string | null, space: DesktopSpace): void {
  try { storage?.setItem(spaceKey(projectId), space); } catch { /* The current space still applies. */ }
}

export function toggleDesktopSpace(space: DesktopSpace): DesktopSpace {
  return space === 'chat' ? 'terminal' : 'chat';
}

export function isDesktopSpaceToggleKey(event: Pick<KeyboardEvent, 'key' | 'ctrlKey' | 'metaKey' | 'shiftKey' | 'altKey'>): boolean {
  return event.ctrlKey && !event.metaKey && !event.shiftKey && !event.altKey
    && event.key === desktopSpacePolicy.toggleKey.slice('Ctrl+'.length);
}

export function desktopSpaceFocus(detail: unknown): { space: 'terminal'; sessionId: string } | null {
  const sessionId = (detail as { sessionId?: unknown } | null | undefined)?.sessionId;
  return typeof sessionId === 'string' && /^[\w.:-]{1,128}$/.test(sessionId)
    ? { space: 'terminal', sessionId }
    : null;
}

export function desktopSpaceCells<T extends { kind: string }>(space: DesktopSpace, cells: readonly T[]): readonly T[] {
  return cells.filter((cell) => (cell.kind === 'chat') === (space === 'chat'));
}

export const REQUEST_TERMINALS_EVENT = 'elanous:request-terminals';
export const DESKTOP_MODE_EVENT = 'elanous:desktop-mode';
export const SELECT_DESKTOP_MODE_EVENT = 'elanous:select-desktop-mode';
export const NEW_CHAT_EVENT = 'elanous:new-chat';
export const DESKTOP_MODE_QUERY = 'mode';
export const NEW_CHAT_QUERY = 'new-chat';

export function projectDesktopUrl(url: URL, newChat = false, entry: DesktopSpace | null = null): URL {
  if (entry) url.searchParams.set(DESKTOP_MODE_QUERY, entry);
  if (newChat) url.searchParams.set(NEW_CHAT_QUERY, '');
  return url;
}

export function desktopModeEntry(value: unknown): DesktopSpace | null {
  return isSpace(value) ? value : null;
}

export function initialDesktopMode(
  storage: StorageLike | null, projectId: string | null, entry: DesktopSpace | null, newChat = false,
): DesktopSpace {
  return newChat ? 'chat' : entry ?? loadDesktopSpace(storage, projectId);
}

export type DesktopModeAction =
  | { kind: 'select'; mode: DesktopSpace }
  | { kind: 'back' | 'new-chat' | 'toggle' | 'split' | 'pty-opened' }
  | { kind: 'request-terminals'; count: number };

export function desktopModeTransition(mode: DesktopSpace, action: DesktopModeAction): DesktopSpace {
  switch (action.kind) {
    case 'split':
    case 'request-terminals': return 'terminal';
    case 'toggle': return toggleDesktopSpace(mode);
    case 'select': return action.mode;
    case 'back':
    case 'new-chat': return 'chat';
    case 'pty-opened': return mode;
  }
}

export function requestedTerminalCount(detail: unknown): number | null {
  const count = (detail as { count?: unknown } | null)?.count;
  return typeof count === 'number' && Number.isSafeInteger(count) && count > 0 ? count : null;
}

export function desktopModeView(mode: DesktopSpace) {
  return {
    activeEntry: mode === 'chat' ? '/chat' : '/term',
    leftList: mode === 'chat' ? 'conversations' : 'session-tree',
    chatPlacement: mode === 'chat' ? 'center' : 'right-top',
  } as const;
}
