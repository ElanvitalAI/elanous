import { afterEach, expect, test } from 'bun:test';
import { JSDOM } from 'jsdom';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MyAppCard } from './MyAppCard';
import type { AppCard } from '@/lib/my-apps/client';

const keys = ['window', 'document', 'navigator', 'HTMLElement', 'Element', 'Node', 'Event'] as const;
const saved = Object.fromEntries(keys.map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
let root: Root | undefined;
let dom: JSDOM | undefined;
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
afterEach(async () => {
  if (root) await act(async () => root?.unmount());
  root = undefined; dom?.window.close();
  for (const key of keys) { const descriptor = saved[key]; if (descriptor) Object.defineProperty(globalThis, key, descriptor); else delete (globalThis as Record<string, unknown>)[key]; }
});

test('registered phone can cancel rollback and must approve before it runs', async () => {
  dom = new JSDOM('<!doctype html><div id="root"></div>', { url: 'http://localhost', pretendToBeVisual: true });
  for (const key of keys) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value: key === 'window' ? dom.window : (dom.window as unknown as Record<string, unknown>)[key] });
  dom.window.document.documentElement.setAttribute('data-phone-finger', '');
  Object.defineProperty(dom.window, 'webkit', { value: { messageHandlers: { elanousPhone: { postMessage() {} } } } });
  const app: AppCard = { id: 'page:demo', title: 'Demo', kind: 'page', state: 'live', liveVersion: '2', address: 'https://example.test', previewAddress: null, changedAt: null, availableActions: ['rollback'], versionCount: 2 };
  let version = 2;
  const actions: string[] = [];
  root = createRoot(dom.window.document.getElementById('root')!);
  await act(async () => { root!.render(createElement(MyAppCard, { app, act: async (_app, action) => { actions.push(action); version = 1; } })); });
  const button = (text: string) => [...dom!.window.document.querySelectorAll('button')].find(item => item.textContent === text) as HTMLButtonElement | undefined;
  await act(async () => { button('Roll back')!.click(); });
  expect(version).toBe(2);
  expect(dom.window.document.querySelector('[role="dialog"]')).not.toBeNull();
  await act(async () => { button('Cancel')!.click(); });
  expect(version).toBe(2);
  expect(actions).toEqual([]);
  await act(async () => { button('Roll back')!.click(); });
  await act(async () => { dom!.window.document.querySelectorAll('[role="dialog"] button')[1]!.dispatchEvent(new dom!.window.MouseEvent('click', { bubbles: true })); });
  expect(actions).toEqual(['rollback']);
  expect(version).toBe(1);
});

test('declared kinds are labelled and the job offers run now, but the page has no restart', async () => {
  dom = new JSDOM('<!doctype html><div id="root"></div>', { url: 'http://localhost', pretendToBeVisual: true });
  for (const key of keys) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value: key === 'window' ? dom.window : (dom.window as unknown as Record<string, unknown>)[key] });
  Object.defineProperty(dom.window.navigator, 'language', { configurable: true, value: 'ko-KR' });
  const base: AppCard = { id: 'hosted:demo', title: 'Demo', kind: 'page', state: 'live', liveVersion: null, address: null, previewAddress: null, changedAt: null, availableActions: [], versionCount: 0 };
  const actions: string[] = [];
  root = createRoot(dom.window.document.getElementById('root')!);
  for (const [kind, label] of [['page', '페이지'], ['service', '서비스'], ['worker', '작업자'], ['job', '작업']] as const) {
    const app = { ...base, kind, availableActions: kind === 'job' ? ['run-now'] : [] };
    await act(async () => { root!.render(createElement(MyAppCard, { app, act: async (_app, action) => { actions.push(action); } })); });
    expect(dom.window.document.querySelector('article')!.textContent).toContain(label);
    const buttons = [...dom.window.document.querySelectorAll('button')];
    expect(buttons.some(button => button.textContent === '다시 시작')).toBe(false);
    const run = buttons.find(button => button.textContent === '지금 실행');
    expect(!!run).toBe(kind === 'job');
    if (run) await act(async () => { run.click(); });
  }
  expect(actions).toEqual(['run-now']);
});

test('worker card displays remaining and failed work counts', async () => {
  dom = new JSDOM('<!doctype html><div id="root"></div>', { url: 'http://localhost', pretendToBeVisual: true });
  for (const key of keys) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value: key === 'window' ? dom.window : (dom.window as unknown as Record<string, unknown>)[key] });
  Object.defineProperty(dom.window.navigator, 'language', { configurable: true, value: 'ko-KR' });
  const app: AppCard = {
    id: 'hosted:mailer', title: 'Mailer', kind: 'worker', state: 'live',
    liveVersion: '1', address: null, previewAddress: null, changedAt: null,
    workCounts: { remaining: 2, failed: 1 }, availableActions: ['start', 'stop'], versionCount: 1,
  };
  root = createRoot(dom.window.document.getElementById('root')!);
  await act(async () => { root!.render(createElement(MyAppCard, { app, act: async () => {} })); });
  expect(dom.window.document.querySelector('article')!.textContent).toContain('남은 일 2 · 실패 1');
});
