import { expect, test } from 'bun:test';
import { JSDOM } from 'jsdom';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { DaemonContext } from '../providers/DaemonProvider';
import { AppPage } from './AppPage';

test('scheduled jobs and protection remain available on the same app page', async () => {
  const dom = new JSDOM('<!doctype html><div id="root"></div>', { url: 'http://localhost/app/apps/detail/?id=notes', pretendToBeVisual: true });
  const keys = ['window', 'document', 'navigator', 'HTMLElement', 'Element', 'Node', 'Event'] as const;
  const saved = Object.fromEntries(keys.map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  const oldAct = (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT;
  for (const key of keys) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value: key === 'window' ? dom.window : (dom.window as unknown as Record<string, unknown>)[key] });
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const calls: string[] = [];
  const client = { fetchJson: async (path: string) => {
    calls.push(path);
    if (path === '/v1/apps') return { apps: [{ slug: 'notes', name: 'Notes', lifecycle: { status: 'live' } }] };
    if (path === '/v1/apps/notes/versions') return { versions: [] };
    if (path === '/v1/my-apps/notes/jobs') return { jobs: [{ name: 'reminder', every: '1d', at: null, run: 'notify', nextRunAt: '2026-01-01T09:00:00Z', lastRunAt: null, lastStatus: null, lastError: null, lastLateRun: false, running: false }] };
    if (path === '/v1/my-apps/hosted%3Anotes/limits') return { refused: 2, visitors: [] };
    if (path === '/v1/my-apps/hosted%3Anotes/people') return { people: [] };
    throw new Error('unavailable');
  } };
  const value = { client, config: { baseUrl: '', token: '', provider: '' }, setConfig() {}, sessionId: '', setSessionId() {} };
  const root = createRoot(dom.window.document.getElementById('root')!);
  try {
    await act(async () => { root.render(createElement(DaemonContext.Provider, { value: value as never }, createElement(AppPage))); });
    const button = (name: string) => Array.from(dom.window.document.querySelectorAll('nav button')).find(item => item.textContent === name) as HTMLButtonElement;
    await act(async () => button('Scheduled Jobs').click());
    expect(calls).toContain('/v1/my-apps/notes/jobs');
    expect(dom.window.document.querySelector('[data-job="reminder"]')?.textContent).toContain('Never run');
    await act(async () => button('Protection').click());
    expect(calls).toContain('/v1/my-apps/hosted%3Anotes/limits');
    expect(calls).toContain('/v1/my-apps/hosted%3Anotes/people');
    expect(dom.window.document.body.textContent).toContain('Refused today: 2');
    expect(dom.window.document.body.textContent).toContain('No people invited yet.');
  } finally {
    await act(async () => root.unmount());
    dom.window.close();
    for (const key of keys) { const descriptor = saved[key]; if (descriptor) Object.defineProperty(globalThis, key, descriptor); else delete (globalThis as Record<string, unknown>)[key]; }
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = oldAct;
  }
});
