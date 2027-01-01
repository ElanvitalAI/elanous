import { expect, test } from 'bun:test';
import { JSDOM } from 'jsdom';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { MyAppCard } from './MyAppCard';
import type { AppCard } from '@/lib/my-apps/client';

test('hosted job remains usable without a daemon provider and reports unavailable history', async () => {
  const dom = new JSDOM('<!doctype html><div id="root"></div>', { url: 'http://localhost' });
  const keys = ['window', 'document', 'navigator', 'HTMLElement', 'Element', 'Node', 'Event'] as const;
  const saved = Object.fromEntries(keys.map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  const previousAct = Object.getOwnPropertyDescriptor(globalThis, 'IS_REACT_ACT_ENVIRONMENT');
  for (const key of keys) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value: key === 'window' ? dom.window : (dom.window as unknown as Record<string, unknown>)[key] });
  Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', { configurable: true, writable: true, value: true });
  const root = createRoot(dom.window.document.getElementById('root')!);
  const app: AppCard = { id: 'hosted:job', title: 'Job', kind: 'job', state: 'live', liveVersion: null, address: null, previewAddress: null, changedAt: null, versionCount: 0, availableActions: ['run-now'] };
  const actions: string[] = [];
  try {
    await act(async () => root.render(createElement(MyAppCard, { app, act: async (_app, action) => { actions.push(action); } })));
    const button = (name: string) => [...dom.window.document.querySelectorAll('button')].find(item => item.textContent === name)!;
    await act(async () => button('Run now').click());
    expect(actions).toEqual(['run-now']);
    await act(async () => button('Build history').click());
    expect(dom.window.document.querySelector('[role="alert"]')?.textContent).toBe('Could not load build history.');
  } finally {
    await act(async () => root.unmount());
    dom.window.close();
    for (const key of keys) { const descriptor = saved[key]; if (descriptor) Object.defineProperty(globalThis, key, descriptor); else delete (globalThis as Record<string, unknown>)[key]; }
    if (previousAct) Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', previousAct); else delete (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT;
  }
});
