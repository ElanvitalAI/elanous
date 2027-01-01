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

const MINE = { id: 'chat-abc', name: 'workflow run chat-schedule-abc', state: 'live', next: ['2026-12-28T00:00:00.000Z'], automation: { id: 'abc', title: 'Booth report', rule: '0 9 * * 1', timeZone: 'Asia/Seoul' } };

test('shows the person\'s automations by title and readable time; the rest is folded', async () => {
  await mount(async () => ({ schedules: [MINE, { id: 'nightly', name: 'nightly backup', state: 'live', next: [], automation: null }, { id: 'old', name: 'old check', state: 'stale', next: [], automation: null }, { id: 'gone', name: 'gone', state: 'off', next: [], automation: null }] }));
  expect([...asked].sort()).toEqual(['/v1/event-rules', '/v1/schedules?includeOff=1']);
  const text = el('automations.list')!.textContent!;
  expect(text).toContain('Booth reportEvery Monday 9:00 AM');
  expect(text).toContain('Next: Monday, December 28 at 9:00 AM');
  expect(text).toContain('It has not run yet.');
  expect(host.textContent).not.toContain('chat-schedule-');
  expect(host.textContent).not.toContain('000Z');
  expect(el('automations.others')!.textContent).toContain('Other schedules on this computer (2)');
  expect(el('automations.row.nightly')!.textContent).toContain('nightly backupOn');
  expect(el('automations.row.old')!.textContent).toContain('It did not run when it should');
});

test('an unfolded schedule that is not from the chat keeps its state: on, paused, running, late, and one this page does not know', async () => {
  const states = { on: 'On', live: 'On', paused: 'Stopped', firing: 'Running now', stale: 'It did not run when it should', blocked: 'blocked' };
  await mount(async () => ({ schedules: Object.keys(states).map((state) => ({ id: state, name: `job ${state}`, state, next: [], automation: null })) }));
  for (const [state, said] of Object.entries(states)) expect(el(`automations.row.${state}`)!.textContent).toBe(`job ${state}${said}`);
});

test('an old one can be moved, a deleted conversation is said, the last run is said', async () => {
  const automation = { ...MINE.automation, old: true };
  await mount(async () => ({ schedules: [{ ...MINE, automation }, { ...MINE, id: 'chat-gone', state: 'off', automation: { ...MINE.automation, id: 'gone', title: 'Gone', conversationGone: true }, lastRun: { at: '2026-12-21T00:00:05.000Z', status: 'error' } }] }));
  const text = host.textContent!;
  expect(text).toContain('Move to the new way');
  expect(text).toContain('Stopped: its conversation was deleted.');
  expect(text).toContain('Start again in a new chat');
  expect(text).toContain('Last run: Monday, December 21 at 9:00 AM. The last run did not finish.');
});

test('Stop and Delete go to the one schedule door; Delete asks first', async () => {
  let rows: unknown[] = [MINE];
  const sent: unknown[] = [];
  const client = { fetchJson: async (_path: string, init?: RequestInit) => {
    if (!init) return { schedules: rows };
    const body = JSON.parse(String(init.body)) as { action: string }; sent.push(body);
    rows = body.action === 'delete' ? [] : [{ ...MINE, state: 'off' }];
    return { ok: true };
  } } as unknown as DaemonClient;
  const daemon = { client, config: { baseUrl: '', token: '', provider: '' }, setConfig: () => {}, sessionId: null, setSessionId: () => {} };
  await act(async () => root.render(createElement(DaemonContext.Provider, { value: daemon as never }, createElement(AutomationsPage))));
  const press = async (label: string) => act(async () => { [...host.querySelectorAll('button')].find((b) => b.textContent === label)!.click(); await new Promise((r) => setTimeout(r, 0)); });
  await press('Stop');
  expect(el('automations.list')!.textContent).toContain('Stopped');
  await press('Delete');
  expect(sent).toHaveLength(1);
  await press('Delete');
  expect(sent).toEqual([{ action: 'disable', id: 'chat-abc' }, { action: 'delete', id: 'chat-abc', confirm: true }]);
  expect(el('automations.empty')).not.toBeNull();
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
