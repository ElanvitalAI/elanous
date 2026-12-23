// DESKTOP-UI-SCALE (polish goal 12-08) — the desktop window's text and UI size. Every number lives in the `ui_scale`
// section of graphs/policies/desktop-ui-scale.yaml; this file only parses, clamps, remembers (localStorage) and applies it
// as the root font size (Tailwind sizes are rem, so text, spacing and controls grow together). Pure apart from the
// storage/root handles passed in.

import { parse } from 'yaml';
import scalePack from '../../../../graphs/policies/desktop-ui-scale.yaml';

export interface UiScalePolicy {
  readonly defaultScale: number;
  readonly min: number;
  readonly max: number;
  readonly step: number;
  readonly narrowWindowPx: number;
  readonly narrowMax: number;
  readonly storageKey: string;
}

interface ScaleStorage { getItem(key: string): string | null; setItem(key: string, value: string): void; removeItem(key: string): void }

function fail(field: string, why: string): never {
  throw new Error(`desktop-layout.yaml: ${field} ${why}`);
}
function positive(value: unknown, field: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) fail(field, 'must be a positive number');
  return value;
}

export function parseUiScalePolicy(raw: unknown): UiScalePolicy {
  const doc = (typeof raw === 'string' ? parse(raw) : raw) as Record<string, unknown> | null;
  const s = doc && typeof doc === 'object' ? doc.ui_scale as Record<string, unknown> | undefined : undefined;
  if (!s || typeof s !== 'object') fail('ui_scale', 'must be a mapping');
  const min = positive(s.min, 'ui_scale.min');
  const max = positive(s.max, 'ui_scale.max');
  if (max <= min) fail('ui_scale.max', 'must be above ui_scale.min');
  const within = (v: number, field: string) => { if (v < min || v > max) fail(field, 'must be within [min, max]'); return v; };
  const defaultScale = within(positive(s.default, 'ui_scale.default'), 'ui_scale.default');
  const narrowMax = within(positive(s.narrow_max, 'ui_scale.narrow_max'), 'ui_scale.narrow_max');
  if (typeof s.storage_key !== 'string' || !s.storage_key.trim()) fail('ui_scale.storage_key', 'must be a name');
  const step = positive(s.step, 'ui_scale.step');
  const onGrid = (v: number, field: string) => { const k = (v - min) / step; if (Math.abs(k - Math.round(k)) > 1e-6) fail(field, 'must sit on the min + k·step grid'); };
  onGrid(defaultScale, 'ui_scale.default');
  onGrid(narrowMax, 'ui_scale.narrow_max');
  return {
    defaultScale, min, max, narrowMax, step,
    narrowWindowPx: positive(s.narrow_window_px, 'ui_scale.narrow_window_px'),
    storageKey: s.storage_key.trim(),
  };
}

let cached: UiScalePolicy | null = null;
export function uiScalePolicy(): UiScalePolicy {
  cached ??= parseUiScalePolicy(scalePack);
  return cached;
}

/** Snap to the policy step and clamp to [min, max]; anything not a number is the default. */
export function clampUiScale(value: number, policy: UiScalePolicy): number {
  if (!Number.isFinite(value)) return policy.defaultScale;
  const snapped = Number((policy.min + Math.round((value - policy.min) / policy.step) * policy.step).toFixed(4));
  return Math.min(policy.max, Math.max(policy.min, snapped));
}

/** The saved scale (none saved = the default · garbage = the default · out of range = clamped). */
export function readUiScale(storage: Pick<ScaleStorage, 'getItem'> | null | undefined, policy: UiScalePolicy): number {
  let raw: string | null = null;
  try { raw = storage?.getItem(policy.storageKey) ?? null; } catch { raw = null; }
  if (raw === null || !raw.trim()) return policy.defaultScale;
  return clampUiScale(Number(raw), policy);
}

export function writeUiScale(storage: Pick<ScaleStorage, 'setItem'> | null | undefined, value: number, policy: UiScalePolicy): number {
  const next = clampUiScale(value, policy);
  try { storage?.setItem(policy.storageKey, String(next)); } catch { /* private mode: applies for this window only */ }
  return next;
}

export function resetUiScale(storage: Pick<ScaleStorage, 'removeItem'> | null | undefined, policy: UiScalePolicy): number {
  try { storage?.removeItem(policy.storageKey); } catch { /* ignore */ }
  return policy.defaultScale;
}

/** A window narrower than `narrow_window_px` keeps its layout: the scale is capped at `narrow_max` there. */
export function effectiveUiScale(scale: number, windowWidth: number, policy: UiScalePolicy): number {
  return windowWidth < policy.narrowWindowPx ? Math.min(scale, policy.narrowMax) : scale;
}

export function applyUiScale(root: { style: { fontSize: string } } | null | undefined, scale: number): void {
  if (root) root.style.fontSize = `${Number((scale * 100).toFixed(2))}%`;
}

/** Fired on window when Settings changes the scale (detail = the chosen scale), so the boot listener re-applies it even
 *  when the device storage refused the write. */
export const UI_SCALE_EVENT = 'elanous:ui-scale';

/** The device storage, or undefined when the window has none or refuses access (the getter itself may throw). */
export function safeLocalStorage(): Storage | undefined {
  try { return typeof window !== 'undefined' ? window.localStorage ?? undefined : undefined; } catch { return undefined; }
}

/** «120%» · «112.5%» — the label shows the applied value exactly. */
export function uiScaleLabel(scale: number): string {
  return `${Number((scale * 100).toFixed(1))}%`;
}
