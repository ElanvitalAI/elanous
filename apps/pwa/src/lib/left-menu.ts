// ONE-LEFT-MENU (대표 12-28 «왼쪽 메뉴들의 레이아웃은 통일해 주세요. 접혔을 때, 펼쳤을 때») — the app window has one left menu with one
// memory. AppShell draws it; a page that has a list of its own puts it into the menu's place for it (`PageList`).
import { createContext, useContext } from 'react';
import { parse } from 'yaml';
import modesPack from '../../../../graphs/policies/desktop-modes.yaml';
import { loadDesktopSides } from './desktop-sides';
import { loadDesktopView } from './desktop-view';

type StorageLike = Pick<Storage, 'getItem' | 'setItem'>;
const pack = (typeof modesPack === 'string' ? parse(modesPack) : modesPack) as { left_menu?: { storage_key?: unknown; folded_width_px?: unknown; open_width_px?: unknown } };
const config = pack.left_menu;
if (typeof config?.storage_key !== 'string' || !config.storage_key || typeof config.folded_width_px !== 'number' || !(config.folded_width_px > 0)
  || typeof config.open_width_px !== 'number' || !(config.open_width_px > config.folded_width_px)) {
  throw new Error('desktop-modes policy: invalid left_menu configuration');
}
export const LEFT_MENU_KEY: string = config.storage_key;
export const leftMenuWidth = { folded: config.folded_width_px, open: config.open_width_px } as const;

/** The memory of the web page's drawer; until 12-28 the app window used it too. */
export const SIDEBAR_KEY = 'elanous.pwa.sidebarOpen';

/**
 * Is the menu open? What a person had set before the menu was one is taken over the first time: the opened names, or the list the
 * full view showed beside the icons, mean open. The simple view showed no list until it was asked for, so it starts folded.
 */
export function loadLeftMenu(storage: StorageLike | null): boolean {
  try {
    const saved = storage?.getItem(LEFT_MENU_KEY);
    if (saved === 'open' || saved === 'folded') return saved === 'open';
    const open = storage?.getItem(SIDEBAR_KEY) === '1' || (loadDesktopView(storage) === 'full' && loadDesktopSides(storage, 'chat').left);
    saveLeftMenu(storage, open);
    return open;
  } catch { return false; }
}

export function saveLeftMenu(storage: StorageLike | null, open: boolean): void {
  try { storage?.setItem(LEFT_MENU_KEY, open ? 'open' : 'folded'); } catch { /* The choice still holds while the app runs. */ }
}

export interface LeftMenuState {
  readonly open: boolean;
  /** Where the page's own list stands under the names; null until the menu is drawn. */
  readonly listPlace: HTMLElement | null;
  /** The foot of the menu, above Settings: small things of the window (the search key). */
  readonly footPlace: HTMLElement | null;
}
/** null = there is no such menu here (a web page, the phone): a page then keeps its list itself. */
export const LeftMenuContext = createContext<LeftMenuState | null>(null);
export const useLeftMenu = (): LeftMenuState | null => useContext(LeftMenuContext);
