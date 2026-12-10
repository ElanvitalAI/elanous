// DESKTOP-UI-SCALE — the desktop UI scale: policy from graphs/policies/desktop-layout.yaml, saved per device, clamped.
import { expect, test } from 'bun:test';
import { uiScaleLabel, applyUiScale, clampUiScale, effectiveUiScale, parseUiScalePolicy, readUiScale, resetUiScale, uiScalePolicy, writeUiScale } from './ui-scale';

function memoryStorage(seed: Record<string, string> = {}) {
  const map = new Map(Object.entries(seed));
  return { getItem: (k: string) => map.get(k) ?? null, setItem: (k: string, v: string) => { map.set(k, v); }, removeItem: (k: string) => { map.delete(k); }, map };
}

test('policy comes from the desktop layout pack and makes the default larger than 1', () => {
  const p = uiScalePolicy();
  // 출처: #44153 DESKTOP-UI-SCALE — the default enlarges (> 100%), graphs/policies/desktop-layout.yaml ui_scale.default
  expect(p.defaultScale).toBeGreaterThan(1);
  expect(p.min).toBeLessThan(p.defaultScale);
  expect(p.max).toBeGreaterThan(p.defaultScale);
  expect(p.storageKey).toContain('uiScale');
});

test('a malformed policy names the field', () => {
  // 출처: #44153 synthetic policy — a default above max is refused (parseUiScalePolicy bound check)
  expect(() => parseUiScalePolicy({ ui_scale: { default: 2, min: 0.8, max: 1.5, step: 0.05, narrow_window_px: 1024, narrow_max: 1.1, storage_key: 'k' } })).toThrow('ui_scale.default');
  expect(() => parseUiScalePolicy({})).toThrow('ui_scale');
  // 출처: #44153 r1 step-grid finding — a synthetic default off the min/step grid is refused
  expect(() => parseUiScalePolicy({ ui_scale: { default: 1.12, min: 0.85, max: 1.5, step: 0.025, narrow_window_px: 1024, narrow_max: 1.15, storage_key: 'k' } })).toThrow('grid');
});

test('no saved value (existing installs) reads the default; a saved value survives a relaunch', () => {
  const p = uiScalePolicy();
  const s = memoryStorage();
  expect(readUiScale(s, p)).toBe(p.defaultScale);
  expect(writeUiScale(s, 1.3, p)).toBe(1.3);
  expect(readUiScale(s, p)).toBe(1.3);
  resetUiScale(s, p);
  expect(readUiScale(s, p)).toBe(p.defaultScale);
});

test('out-of-range and garbage input is clamped or falls back', () => {
  const p = uiScalePolicy();
  expect(clampUiScale(9, p)).toBe(p.max);
  expect(clampUiScale(0.1, p)).toBe(p.min);
  expect(clampUiScale(Number.NaN, p)).toBe(p.defaultScale);
  expect(clampUiScale(1.1234, p)).toBe(1.125);
  expect(uiScaleLabel(1.125)).toBe('112.5%');
  expect(uiScaleLabel(1.2)).toBe('120%');
  expect(readUiScale(memoryStorage({ [p.storageKey]: '42' }), p)).toBe(p.max);
  expect(readUiScale(memoryStorage({ [p.storageKey]: 'big' }), p)).toBe(p.defaultScale);
});

test('a small window caps the effective scale; apply sets the root font size', () => {
  const p = uiScalePolicy();
  expect(effectiveUiScale(p.max, p.narrowWindowPx - 1, p)).toBe(p.narrowMax);
  expect(effectiveUiScale(p.max, p.narrowWindowPx, p)).toBe(p.max);
  expect(effectiveUiScale(p.min, 400, p)).toBe(p.min);
  const root = { style: { fontSize: '' } };
  applyUiScale(root, 1.25);
  expect(root.style.fontSize).toBe('125%');
});
