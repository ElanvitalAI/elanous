import { afterEach, expect, test } from 'bun:test';
import { JSDOM } from 'jsdom';
import { act } from 'react';
import type { Root } from 'react-dom/client';
import { DesktopAccountCard } from './DesktopAccountCard';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const keys = ['window', 'document', 'navigator', 'localStorage', 'HTMLElement', 'Event', 'CustomEvent'] as const;
const saved = Object.fromEntries(keys.map((k) => [k, Object.getOwnPropertyDescriptor(globalThis, k)]));
let root: Root | undefined;
afterEach(async () => {
  if (root) await act(async () => { root!.unmount(); });
  root = undefined;
  for (const k of keys) { const d = saved[k]; if (d) Object.defineProperty(globalThis, k, d); else delete (globalThis as Record<string, unknown>)[k]; }
});
async function show(userAgent: string) {
  const dom = new JSDOM('<!doctype html><html><body><div id="r"></div></body></html>', { url: 'http://localhost/' });
  const opened: string[] = [];
  Object.defineProperty(dom.window, 'open', { value: (url: string) => { opened.push(url); return null; } });
  for (const k of keys) Object.defineProperty(globalThis, k, { configurable: true, writable: true, value: k === 'window' ? dom.window : k === 'navigator' ? { userAgent, language: 'ko-KR' } : (dom.window as unknown as Record<string, unknown>)[k] });
  const { createRoot } = await import('react-dom/client');
  root = createRoot(dom.window.document.getElementById('r')!);
  await act(async () => { root!.render(<DesktopAccountCard />); });
  return { doc: dom.window.document, opened };
}

test('desktop: Settings starts with the account, the phone, the vault, My info and updates, each one press away', async () => {
  const { doc, opened } = await show('Mozilla/5.0 Electron/38.0.0');
  const buttons = [...doc.querySelectorAll<HTMLButtonElement>('[data-settings-section]')];
  expect(buttons.map((item) => item.firstElementChild?.textContent)).toEqual(['계정', '휴대폰', '금고', '내 정보', '업데이트']);
  for (const item of buttons) await act(async () => { item.click(); });
  expect(opened).toEqual(['elanous://settings/account', 'elanous://settings/phone', 'elanous://settings/vault', 'elanous://settings/browser', 'elanous://settings/updates']);
});

test('a plain browser has no settings window, so no card', async () => {
  const { doc } = await show('Mozilla/5.0 Chrome/140');
  expect(doc.querySelector('[data-el="desktop-account-card"]')).toBeNull();
});
