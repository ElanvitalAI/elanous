import { parse } from 'yaml';
import modesPack from '../../../../graphs/policies/desktop-modes.yaml';

export type DesktopView = 'simple' | 'full';
type StorageLike = Pick<Storage, 'getItem' | 'setItem'>;
const pack = (typeof modesPack === 'string' ? parse(modesPack) : modesPack) as { view?: { default?: unknown; storage_key?: unknown; parts_storage_key?: unknown } };
if (pack.view?.default !== 'simple' || typeof pack.view.storage_key !== 'string' || !pack.view.storage_key || typeof pack.view.parts_storage_key !== 'string' || !pack.view.parts_storage_key) {
  throw new Error('desktop-modes policy: invalid view configuration');
}
export const DESKTOP_VIEW_STORAGE_KEY = pack.view.storage_key;
export const DESKTOP_VIEW_EVENT = 'elanous:desktop-view';
export const DESKTOP_VIEW_PARTS_KEY = pack.view.parts_storage_key;
export const DESKTOP_VIEW_PARTS_EVENT = 'elanous:desktop-view-parts';
export const DESKTOP_VIEW_PARTS = ['rail', 'studios', 'usage', 'bottom', 'account'] as const;
export type DesktopViewPart = typeof DESKTOP_VIEW_PARTS[number];
export type DesktopViewParts = Readonly<Record<DesktopViewPart, boolean>>;
export function loadDesktopViewParts(storage: StorageLike | null): DesktopViewParts {
  let saved: unknown;
  try { saved = JSON.parse(storage?.getItem(DESKTOP_VIEW_PARTS_KEY) ?? '{}'); } catch { saved = {}; }
  const object = saved && typeof saved === 'object' ? saved as Record<string, unknown> : {};
  return { rail: object.rail === true, studios: object.studios === true, usage: object.usage === true, bottom: object.bottom === true, account: object.account === true };
}
export function saveDesktopViewParts(storage: StorageLike | null, parts: DesktopViewParts): void {
  try { storage?.setItem(DESKTOP_VIEW_PARTS_KEY, JSON.stringify(parts)); } catch { /* Choice applies for this session. */ }
}
export function loadDesktopView(storage: StorageLike | null): DesktopView {
  try { return storage?.getItem(DESKTOP_VIEW_STORAGE_KEY) === 'full' ? 'full' : 'simple'; }
  catch { return 'simple'; }
}
export function saveDesktopView(storage: StorageLike | null, view: DesktopView): void {
  try { storage?.setItem(DESKTOP_VIEW_STORAGE_KEY, view); } catch { /* Current choice still works. */ }
}
