import { afterEach, expect, test } from 'bun:test';
import { JSDOM } from 'jsdom';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { DaemonContext } from '../providers/DaemonProvider';
import { Numbers } from './Numbers';

const keys = ['window', 'document', 'navigator', 'HTMLElement', 'Element', 'Node', 'Event'] as const;
const saved = Object.fromEntries(keys.map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
let dom: JSDOM | undefined;
let root: Root | undefined;
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

afterEach(async () => {
  if (root) await act(async () => root?.unmount());
  root = undefined;
  dom?.window.close();
  for (const key of keys) {
    const descriptor = saved[key];
    if (descriptor) Object.defineProperty(globalThis, key, descriptor);
    else delete (globalThis as Record<string, unknown>)[key];
  }
});

function setup(fetchJson: (path: string) => Promise<unknown>) {
  dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost/', pretendToBeVisual: true });
  for (const key of keys) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value: key === 'window' ? dom.window : (dom.window as unknown as Record<string, unknown>)[key] });
  root = createRoot(dom.window.document.getElementById('root')!);
  const value = { client: { fetchJson }, config: { baseUrl: '', token: '', provider: '' }, setConfig() {}, sessionId: '', setSessionId() {} };
  return async (slug: string) => act(async () => { root!.render(createElement(DaemonContext.Provider, { value: value as never }, createElement(Numbers, { slug }))); });
}

test('numbers preserve summaries, chart and daily visitor table', async () => {
  const today = new Date().toISOString().slice(0, 10);
  const paths: string[] = [];
  const show = setup(async path => { paths.push(path); return { days: [
    { day: today, visitors: ['a', 'b'], hours: [{ requests: 4, answers: { '4xx': 1, '5xx': 0 }, durationsMs: [40, 10, 30, 20] }] },
    { day: '2001-01-01', visitors: ['c'], hours: [{ requests: 2, answers: { '4xx': 0, '5xx': 1 }, durationsMs: [60, 50] }] },
  ] }; });
  await show('notes & plans');
  expect(paths).toEqual(['/v1/my-apps/hosted%3Anotes%20%26%20plans/numbers']);
  const sections = [...dom!.window.document.querySelectorAll('section')];
  expect(sections.map(section => section.textContent)).toEqual([
    'TodayRequests4Error share25.0%Middle response time20 ms',
    'Seven daysRequests6Error share33.3%Middle response time30 ms',
  ]);
  const rows = [...dom!.window.document.querySelectorAll('tbody tr')].map(row => [...row.querySelectorAll('td')].map(cell => cell.textContent));
  expect(rows).toEqual([[today, '4', '2'], ['2001-01-01', '2', '1']]);
  expect([...dom!.window.document.querySelectorAll('[aria-hidden="true"] .bg-primary')].map(bar => (bar as HTMLElement).style.width)).toEqual(['100%', '50%']);
  expect(dom!.window.document.body.textContent).toContain('Visitor addresses, queries and bodies are not kept.');
});

test('numbers show empty data rather than an error', async () => {
  const show = setup(async () => ({ days: [] }));
  await show('empty');
  expect([...dom!.window.document.querySelectorAll('section')].map(section => section.textContent)).toEqual([
    'TodayRequests0Error share0%Middle response timeNo response time yet',
    'Seven daysRequests0Error share0%Middle response timeNo response time yet',
  ]);
  expect(dom!.window.document.querySelectorAll('tbody tr')).toHaveLength(0);
  expect(dom!.window.document.querySelector('[role="alert"]')).toBeNull();
});

test('numbers report read failure and ignore an earlier app response', async () => {
  let resolveOld!: (value: unknown) => void;
  let rejectNew!: (error: Error) => void;
  const paths: string[] = [];
  const show = setup(path => {
    paths.push(path);
    return path.includes('old') ? new Promise(resolve => { resolveOld = resolve; }) : new Promise((_resolve, reject) => { rejectNew = reject; });
  });
  await show('old');
  expect(dom!.window.document.querySelector('[role="status"]')?.textContent).toBe('Loading apps…');
  await show('new');
  await act(async () => { resolveOld({ days: [] }); });
  expect(dom!.window.document.querySelector('[role="status"]')?.textContent).toBe('Loading apps…');
  await act(async () => { rejectNew(new Error('offline')); });
  expect(dom!.window.document.querySelector('[role="alert"]')?.textContent).toBe('Could not load numbers.');
  expect(paths).toEqual(['/v1/my-apps/hosted%3Aold/numbers', '/v1/my-apps/hosted%3Anew/numbers']);
});

test('numbers display supplied slowest paths', async () => {
  const show = setup(async () => ({ days: [], slowestPaths: [{ path: '/slow', medianResponseTimeMs: 42, requests: 3 }] }));
  await show('slow');
  const table = [...dom!.window.document.querySelectorAll('table')].find(table => table.querySelector('caption')?.textContent === 'Slowest paths');
  expect(table).not.toBeUndefined();
  expect([...table!.querySelectorAll('tbody tr')].map(row => [...row.querySelectorAll('th,td')].map(cell => cell.textContent))).toEqual([['/slow', '3', '42 ms']]);
});
