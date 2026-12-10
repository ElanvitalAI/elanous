// DESKTOP-UI-SCALE — the real card rendered into a DOM (jsdom + react-dom): default · change · Reset as the person sees it.
import { afterEach, expect, test } from 'bun:test';
import { JSDOM } from 'jsdom';
import { act } from 'react';
import type { Root } from 'react-dom/client';
import { UiScaleCard } from './UiScaleCard';
import { UiScaleBoot } from '@/components/providers/UiScaleBoot';
import { uiScalePolicy } from '@/lib/ui-scale';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const keys = ['window', 'document', 'navigator', 'localStorage', 'HTMLElement', 'Event', 'CustomEvent'] as const;
const saved = Object.fromEntries(keys.map((k) => [k, Object.getOwnPropertyDescriptor(globalThis, k)]));
let root: Root | undefined;
afterEach(async () => {
  if (root) await act(async () => { root!.unmount(); });
  root = undefined;
  for (const k of keys) { const d = saved[k]; if (d) Object.defineProperty(globalThis, k, d); else delete (globalThis as Record<string, unknown>)[k]; }
});

test('rendered card: range holds 1.125 and reads 112.5% by default, follows a change, and Reset brings both back', async () => {
  const p = uiScalePolicy();
  const dom = new JSDOM('<!doctype html><html><body><div id="r"></div></body></html>', { url: 'http://localhost/' });
  for (const k of keys) Object.defineProperty(globalThis, k, { configurable: true, writable: true, value: k === 'window' ? dom.window : k === 'navigator' ? { userAgent: 'Mozilla/5.0 Electron/38.0.0' } : (dom.window as unknown as Record<string, unknown>)[k] });
  // react-dom decides «is there a DOM» when it loads: load it after the DOM globals exist.
  const { createRoot } = await import('react-dom/client');
  root = createRoot(dom.window.document.getElementById('r')!);
  await act(async () => { root!.render(<><UiScaleBoot /><UiScaleCard /></>); });
  const doc = dom.window.document;
  const input = () => doc.querySelector<HTMLInputElement>('[data-el="ui-scale-input"]')!;
  const label = () => doc.querySelector('[data-el="ui-scale-value"]')!.textContent;
  const expectRangeValue = (value: string) => {
    const range = input();
    expect(range.value).toBe(value);
    expect(range.validity.stepMismatch).toBe(false);
  };
  expect(input().min).toBe(String(p.min));
  expect(input().max).toBe(String(p.max));
  expect(input().step).toBe(String(p.step));
  expect(p.defaultScale).toBe(1.125);
  expectRangeValue('1.125');
  expect(label()).toBe('112.5%');
  expect(doc.documentElement.style.fontSize).toBe('112.5%');
  await act(async () => {
    const el = input();
    Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value')!.set!.call(el, '1.3');
    el.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
  });
  expectRangeValue('1.3');
  expect(label()).toBe('130%');
  expect(doc.documentElement.style.fontSize).toBe('130%');
  await act(async () => { doc.querySelector<HTMLButtonElement>('[data-el="ui-scale-reset"]')!.click(); });
  expectRangeValue('1.125');
  expect(label()).toBe('112.5%');
  expect(doc.documentElement.style.fontSize).toBe('112.5%');
  expect(dom.window.localStorage.getItem(p.storageKey)).toBeNull();
});
