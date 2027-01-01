import { afterEach, expect, test } from 'bun:test';
import { JSDOM } from 'jsdom';
import { act } from 'react';
import type { Root } from 'react-dom/client';
import { DesktopAccountCard } from './DesktopAccountCard';
import { ScreenCommandCard } from './ScreenCommandCard';
import { IntentPanelSettingsCard } from './IntentPanelSettingsCard';
import { screenWords } from '@/lib/screen-words';
import { skydivePermissionRows } from '../../../../../src/skydive-permissions';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const keys = ['window', 'document', 'navigator', 'localStorage', 'HTMLElement', 'Event', 'CustomEvent'] as const;
const saved = Object.fromEntries(keys.map(k => [k, Object.getOwnPropertyDescriptor(globalThis, k)]));
let root: Root | undefined;
afterEach(async () => {
  if (root) await act(async () => { root!.unmount(); });
  root = undefined;
  for (const k of keys) { const d = saved[k]; if (d) Object.defineProperty(globalThis, k, d); else delete (globalThis as Record<string, unknown>)[k]; }
});

test('nested settings cards follow language changes without remounting', async () => {
  const dom = new JSDOM('<!doctype html><div id="r"></div>', { url: 'http://localhost/' });
  const navigator = { userAgent: 'Electron/38.0.0', platform: 'MacIntel', language: 'en-US' };
  Object.defineProperty(dom.window, 'open', { value: () => null });
  for (const k of keys) Object.defineProperty(globalThis, k, { configurable: true, writable: true, value: k === 'window' ? dom.window : k === 'navigator' ? navigator : (dom.window as unknown as Record<string, unknown>)[k] });
  const { createRoot } = await import('react-dom/client');
  root = createRoot(dom.window.document.getElementById('r')!);
  await act(async () => { root!.render(<><DesktopAccountCard /><ScreenCommandCard /><IntentPanelSettingsCard /></>); });
  const labels = (title: string) => ({ title, trial: '', reset: '', guide: '', privacy: '', ask: '', open: '', failed: '', screen: ['Screen', 'Screen description'], denied: 'Denied' });
  await act(async () => { dom.window.dispatchEvent(new dom.window.CustomEvent('elanous-screen-command', { detail: {
    messages: { en: labels('Screen control'), ko: labels('화면 제어') }, items: ['screen'], failed: [], enabled: true, adHoc: false, rows: { screen: 'denied' },
  } })); });
  expect(dom.window.document.body.textContent).toContain('Account');
  expect(dom.window.document.body.textContent).toContain('Screen control');
  await act(async () => { navigator.language = 'ko-KR'; dom.window.dispatchEvent(new dom.window.Event('languagechange')); });
  expect(dom.window.document.body.textContent).toContain('계정');
  expect(dom.window.document.body.textContent).toContain('화면 제어');
  expect(dom.window.document.querySelector('[role="radiogroup"]')?.getAttribute('aria-label')).toBe('다음에 할 일 제안');
  await act(async () => { navigator.language = 'en-US'; dom.window.dispatchEvent(new dom.window.Event('languagechange')); });
  expect(dom.window.document.body.textContent).toContain('Account');
  expect(dom.window.document.body.textContent).toContain('Screen control');
  expect(screenWords('Settings', true)).toBe('설정');
  expect(screenWords('Settings', false)).toBe('Settings');
});

test('the Skydive switch names what its page still misses, with a Korean button, and lists no permission a second time', async () => {
  const dom = new JSDOM('<!doctype html><div id="r"></div>', { url: 'http://localhost/' });
  const navigator = { userAgent: 'Electron/38.0.0', platform: 'MacIntel', language: 'ko-KR' };
  Object.defineProperty(dom.window, 'open', { value: () => null });
  for (const k of keys) Object.defineProperty(globalThis, k, { configurable: true, writable: true, value: k === 'window' ? dom.window : k === 'navigator' ? navigator : (dom.window as unknown as Record<string, unknown>)[k] });
  const { createRoot } = await import('react-dom/client');
  root = createRoot(dom.window.document.getElementById('r')!);
  await act(async () => { root!.render(<ScreenCommandCard />); });
  const t = { title: 'S', guide: '', privacy: '', failed: '', reset: '', screen: ['화면 녹화', ''], accessibility: ['손쉬운 사용', ''] };
  const say = async (screen: string) => await act(async () => {
    dom.window.dispatchEvent(new dom.window.CustomEvent('elanous-screen-command', { detail: { messages: { en: t, ko: t }, items: ['screen', 'accessibility'], failed: [], enabled: true, adHoc: false, rows: { screen: 'denied', accessibility: 'granted' } } }));
    dom.window.dispatchEvent(new dom.window.CustomEvent('elanous-skydive-permissions', { detail: { rows: Object.fromEntries(skydivePermissionRows('darwin').map(row => [row.id, row.id === 'screen' ? screen : 'allowed'])) } }));
  });
  await say('not-yet');
  const label = screenWords(skydivePermissionRows('darwin').find(row => row.id === 'screen')!.label, true);
  expect(dom.window.document.querySelector('[data-permissions-missing]')?.textContent).toBe(`아직 허락하지 않은 것: ${label}`);
  expect(dom.window.document.querySelector('button')?.textContent).toBe('권한 안내 시작');
  expect(dom.window.document.body.textContent).not.toMatch(/거부됨|Denied|Guide me/);
  await say('allowed');
  expect(dom.window.document.querySelector('[data-permissions-missing]')).toBeNull();
});
