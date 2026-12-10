// Automations — the real page with only the daemon client stood in for: a list, an empty list, an error.
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { act, createElement } from 'react';
import { parseHTML } from 'linkedom';
import { DaemonContext } from '@/components/providers/DaemonProvider';
import type { DaemonClient } from '@/lib/daemon-client';
import AutomationsPage from './page';

const originals = { window: globalThis.window, document: globalThis.document, act: (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT };
let root: import('react-dom/client').Root;
let host: HTMLElement;
const asked: string[] = [];

beforeEach(async () => {
  asked.length = 0;
  const { window } = parseHTML('<!doctype html><html><body><div id="root"></div></body></html>');
  Object.assign(globalThis, { window, document: window.document });
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.getElementById('root')!;
  const { createRoot } = await import('react-dom/client');
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => { root.unmount(); });
  Object.assign(globalThis, originals);
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = originals.act;
});

async function mount(answer: () => Promise<unknown>): Promise<void> {
  const client = { fetchJson: async (path: string) => { asked.push(path); return answer(); } } as unknown as DaemonClient;
  const daemon = { client, config: { baseUrl: '', token: '', provider: '' }, setConfig: () => {}, sessionId: null, setSessionId: () => {} };
  await act(async () => root.render(createElement(DaemonContext.Provider, { value: daemon as never }, createElement(AutomationsPage))));
  await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
}
const el = (id: string) => host.querySelector(`[data-el="${id}"]`);

test('lists the daemon schedules with state and next run', async () => {
  await mount(async () => ({ schedules: [{ id: 'daily-digest', name: 'Daily digest', state: 'on', next: ['2026-12-09T09:00:00+09:00'] }, { id: 'weekly', name: 'Weekly report', state: 'paused', next: [] }] }));
  expect(asked).toEqual(['/v1/schedules']);
  expect([...host.querySelectorAll('[data-el^="automations.row."]')].map((li) => li.textContent)).toEqual(['Daily digestonnext 2026-12-09T09:00:00+09:00', 'Weekly reportpaused']);
});

test('an empty list says so', async () => {
  await mount(async () => ({ schedules: [] }));
  expect(el('automations.empty')?.textContent).toContain('No automations yet');
  expect(el('automations.list')).toBeNull();
});

test('a daemon error says so (no endless loading)', async () => {
  await mount(async () => { throw new Error('daemon offline'); });
  expect(el('automations.error')?.textContent).toContain('daemon offline');
  expect(host.textContent).not.toContain('Loading');
});
