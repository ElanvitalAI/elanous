// DESKTOP-UI-SCALE — Settings → Display: adjust, reset, clamp; the boot applier re-applies on change. Desktop window only.
import { afterEach, expect, test } from 'bun:test';
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer';
import { UiScaleCard } from './UiScaleCard';
import { UiScaleBoot } from '@/components/providers/UiScaleBoot';
import { uiScalePolicy } from '@/lib/ui-scale';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const saved = { navigator: Object.getOwnPropertyDescriptor(globalThis, 'navigator'), window: Object.getOwnPropertyDescriptor(globalThis, 'window'), document: Object.getOwnPropertyDescriptor(globalThis, 'document'), localStorage: Object.getOwnPropertyDescriptor(globalThis, 'localStorage') };
let tree: ReactTestRenderer | undefined;
afterEach(async () => {
  if (tree) await act(async () => { tree!.unmount(); });
  tree = undefined;
  for (const [k, d] of Object.entries(saved)) { if (d) Object.defineProperty(globalThis, k, d); else delete (globalThis as Record<string, unknown>)[k]; }
});

function world(userAgent: string, width = 1440, opts: { getterThrows?: boolean; writeThrows?: boolean } = {}) {
  const map = new Map<string, string>();
  const storage = { getItem: (k: string) => map.get(k) ?? null, setItem: (k: string, v: string) => { if (opts.writeThrows) throw new Error('quota'); map.set(k, v); }, removeItem: (k: string) => { map.delete(k); } };
  const win = new EventTarget() as EventTarget & { innerWidth: number; localStorage: typeof storage };
  win.innerWidth = width;
  Object.defineProperty(win, 'localStorage', { get: () => { if (opts.getterThrows) throw new Error('SecurityError'); return storage; } });
  const root = { style: { fontSize: '' } };
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { userAgent } });
  Object.defineProperty(globalThis, 'window', { configurable: true, value: win });
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: storage });
  Object.defineProperty(globalThis, 'document', { configurable: true, value: { documentElement: root } });
  return { map, root, win };
}
const text = (el: string) => byEl(el).children.join('');
const byEl = (el: string): ReactTestInstance => tree!.root.find((n) => typeof n.type === 'string' && n.props['data-el'] === el);

test('desktop: default applied on first launch, slider adjusts, out-of-range clamps, reset restores', async () => {
  const p = uiScalePolicy();
  const w = world('Mozilla/5.0 Electron/38.0.0');
  await act(async () => { tree = create(<><UiScaleBoot /><UiScaleCard /></>); });
  expect(w.root.style.fontSize).toBe(`${Math.round(p.defaultScale * 1000) / 10}%`);
  expect(byEl('ui-scale-value').children).toEqual([`${Math.round(p.defaultScale * 1000) / 10}%`]);
  expect(byEl('ui-scale-input').props.value).toBe(p.defaultScale);
  await act(async () => { byEl('ui-scale-input').props.onChange({ target: { value: '1.3' } }); });
  expect(w.map.get(p.storageKey)).toBe('1.3');
  expect(w.root.style.fontSize).toBe('130%');
  await act(async () => { byEl('ui-scale-input').props.onChange({ target: { value: '7' } }); });
  expect(w.map.get(p.storageKey)).toBe(String(p.max));
  await act(async () => { byEl('ui-scale-reset').props.onClick(); });
  expect(w.map.has(p.storageKey)).toBe(false);
  expect(w.root.style.fontSize).toBe(`${Math.round(p.defaultScale * 1000) / 10}%`);
});

test('desktop small window caps the applied scale', async () => {
  const p = uiScalePolicy();
  const w = world('Electron/38', p.narrowWindowPx - 100);
  w.map.set(p.storageKey, String(p.max));
  await act(async () => { tree = create(<UiScaleBoot />); });
  expect(w.root.style.fontSize).toBe(`${Math.round(p.narrowMax * 100)}%`);
});

test('browser (not desktop): no card, root untouched', async () => {
  const w = world('Mozilla/5.0 Safari');
  await act(async () => { tree = create(<><UiScaleBoot /><UiScaleCard /></>); });
  expect(tree!.toJSON()).toBeNull();
  expect(w.root.style.fontSize).toBe('');
});


test('storage getter throws: still adjusts and resets inside this window', async () => {
  const p = uiScalePolicy();
  const w = world('Electron/38', 1440, { getterThrows: true });
  await act(async () => { tree = create(<><UiScaleBoot /><UiScaleCard /></>); });
  await act(async () => { byEl('ui-scale-input').props.onChange({ target: { value: '1.3' } }); });
  expect(w.root.style.fontSize).toBe('130%');
  expect(text('ui-scale-value')).toBe('130%');
  await act(async () => { byEl('ui-scale-reset').props.onClick(); });
  expect(w.root.style.fontSize).toBe(`${Math.round(p.defaultScale * 1000) / 10}%`);
});

test('storage refuses the write: the chosen scale still applies in this window', async () => {
  const w = world('Electron/38', 1440, { writeThrows: true });
  await act(async () => { tree = create(<><UiScaleBoot /><UiScaleCard /></>); });
  await act(async () => { byEl('ui-scale-input').props.onChange({ target: { value: '1.4' } }); });
  expect(w.root.style.fontSize).toBe('140%');
  // Another window writes an unrelated key: the choice made here stays.
  const other = Object.assign(new Event('storage'), { key: 'elanous.pwa.theme' });
  await act(async () => { w.win.dispatchEvent(other); });
  expect(w.root.style.fontSize).toBe('140%');
  expect(text('ui-scale-value')).toBe('140%');
  await act(async () => { byEl('ui-scale-reset').props.onClick(); });
  const p = uiScalePolicy();
  expect(w.root.style.fontSize).toBe(`${Math.round(p.defaultScale * 1000) / 10}%`);
  expect(text('ui-scale-value')).toBe(`${Math.round(p.defaultScale * 1000) / 10}%`);
});

test('a garbage saved key reads as the default and Reset still deletes it', async () => {
  const p = uiScalePolicy();
  const w = world('Electron/38');
  w.map.set(p.storageKey, 'huge');
  await act(async () => { tree = create(<><UiScaleBoot /><UiScaleCard /></>); });
  expect(byEl('ui-scale-reset').props.disabled).toBeFalsy();
  await act(async () => { byEl('ui-scale-reset').props.onClick(); });
  expect(w.map.has(p.storageKey)).toBe(false);
});

test('another desktop window changes the scale: card and root follow', async () => {
  const p = uiScalePolicy();
  const w = world('Electron/38');
  await act(async () => { tree = create(<><UiScaleBoot /><UiScaleCard /></>); });
  w.map.set(p.storageKey, '1.2');
  await act(async () => { w.win.dispatchEvent(Object.assign(new Event('storage'), { key: p.storageKey })); });
  expect(text('ui-scale-value')).toBe('120%');
  expect(w.root.style.fontSize).toBe('120%');
});
