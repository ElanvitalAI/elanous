import { afterEach, expect, test } from 'bun:test';
import { JSDOM } from 'jsdom';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { DaemonContext } from '../providers/DaemonProvider';
import { AppPage } from './AppPage';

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

test('metrics and historical preview both work on the same app page', async () => {
  dom = new JSDOM('<!doctype html><div id="root"></div>', { url: 'http://localhost/app/apps/detail/?id=notes', pretendToBeVisual: true });
  for (const key of keys) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value: key === 'window' ? dom.window : (dom.window as unknown as Record<string, unknown>)[key] });
  const opened: string[] = [];
  Object.defineProperty(dom.window, 'open', { value: () => ({ opener: {}, location: { replace: (url: string) => opened.push(url) }, close() {} }) });
  const summary = { requests: 7, errors: 1, errorRate: 1 / 7, medianResponseTimeMs: 23, tailResponseTimeMs: 40, bytesSent: 100 };
  const client = { fetchJson: async (path: string) => {
    if (path === '/v1/apps') return { apps: [{ slug: 'notes', name: 'Notes' }] };
    if (path === '/v1/apps/notes/versions') return { versions: [{ versionId: 'v1', environment: 'simulation', trigger: 'edit', occurredAt: '2026-01-01T00:00:00Z', previewAvailability: 'available' }] };
    if (path === '/v1/apps/notes/numbers') return { ...summary, today: summary, sevenDay: summary, hourly: {}, statusClasses: { '2xx': 6, '4xx': 1, '5xx': 0 }, slowestPaths: [] };
    if (path === '/v1/apps/notes/versions/v1/preview?environment=simulation') return { previewUrl: 'http://127.0.0.1:1234/preview' };
    throw new Error('unavailable');
  } };
  const value = { client, config: { baseUrl: '', token: '', provider: '' }, setConfig() {}, sessionId: '', setSessionId() {} };
  root = createRoot(dom.window.document.getElementById('root')!);
  await act(async () => { root!.render(createElement(DaemonContext.Provider, { value: value as never }, createElement(AppPage))); });
  await act(async () => (dom!.window.document.querySelector('[data-version="v1"] button') as HTMLButtonElement).click());
  expect(opened).toEqual(['http://127.0.0.1:1234/preview']);
  const metricsTab = [...dom.window.document.querySelectorAll('button')].find(button => button.textContent === 'Metrics');
  expect(metricsTab).toBeDefined();
  await act(async () => metricsTab!.click());
  expect(dom.window.document.body.textContent).toContain('Today requests');
  expect(dom.window.document.body.textContent).toContain('23 ms');
  expect(dom.window.document.body.textContent).toContain('7');
});

test('logs and request metrics remain available alongside version notes', async () => {
  dom = new JSDOM('<!doctype html><div id="root"></div>', { url: 'http://localhost/app/apps/detail/?id=notes', pretendToBeVisual: true });
  for (const key of keys) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value: key === 'window' ? dom.window : (dom.window as unknown as Record<string, unknown>)[key] });
  const summary = { requests: 7, errors: 1, errorRate: 1 / 7, medianResponseTimeMs: 23, tailResponseTimeMs: 40, bytesSent: 100 };
  const client = { fetchJson: async (path: string) => {
    if (path === '/v1/apps') return { apps: [{ slug: 'notes', name: 'Notes', lifecycle: { status: 'live', currentVersion: 'v1' } }] };
    if (path === '/v1/apps/notes/versions') return { versions: [{ versionId: 'v1', environment: 'live', trigger: 'edit', occurredAt: '2026-01-01T00:00:00Z', note: { sentence: 'Updated notes', counts: { added: 1, changed: 0, removed: 0 }, files: [{ path: 'note.txt', kind: 'added' }] } }] };
    if (path === '/v1/apps/notes/numbers') return { ...summary, today: summary, sevenDay: summary, hourly: {}, statusClasses: { '2xx': 6, '4xx': 1, '5xx': 0 }, slowestPaths: [] };
    if (path === '/v1/my-apps/hosted%3Anotes/logs') return { records: [{ time: '2026-01-01T00:00:00Z', version: 'v1', stream: 'stderr', line: 'real log line' }], before: 0 };
    throw new Error('unavailable');
  } };
  const value = { client, config: { baseUrl: '', token: '', provider: '' }, setConfig() {}, sessionId: '', setSessionId() {} };
  root = createRoot(dom.window.document.getElementById('root')!);
  await act(async () => { root!.render(createElement(DaemonContext.Provider, { value: value as never }, createElement(AppPage))); });
  expect(dom.window.document.body.textContent).toContain('Updated notes');
  expect(dom.window.document.body.textContent).toContain('note.txt');
  const logsTab = [...dom.window.document.querySelectorAll('button')].find(button => button.textContent === 'Logs');
  expect(logsTab).toBeDefined();
  await act(async () => logsTab!.click());
  expect(dom.window.document.body.textContent).toContain('real log line');
  const metricsTab = [...dom.window.document.querySelectorAll('button')].find(button => button.textContent === 'Metrics');
  expect(metricsTab).toBeDefined();
  await act(async () => metricsTab!.click());
  expect(dom.window.document.body.textContent).toContain('Today requests');
  expect(dom.window.document.body.textContent).toContain('23 ms');
});

test('the app page opens the selected historical version and reports unavailable snapshots', async () => {
  dom = new JSDOM('<!doctype html><div id="root"></div>', { url: 'http://localhost/app/apps/detail/?id=notes', pretendToBeVisual: true });
  for (const key of keys) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value: key === 'window' ? dom.window : (dom.window as unknown as Record<string, unknown>)[key] });
  const opened: string[] = [], calls: string[] = [];
  Object.defineProperty(dom.window, 'open', { value: () => ({ opener: {}, location: { replace: (url: string) => opened.push(url) }, close() {} }) });
  const client = { fetchJson: async (path: string, init?: RequestInit) => {
    calls.push(`${init?.method ?? 'GET'} ${path}`);
    if (path === '/v1/apps') return { apps: [{ slug: 'notes', name: 'Notes', lifecycle: { status: 'live', currentVersion: 'v2' } }] };
    if (path === '/v1/apps/notes/versions') return { versions: [
      { versionId: 'v1', environment: 'simulation', trigger: 'edit', occurredAt: '2026-01-01T00:00:00Z', previewAvailability: 'available' },
      { versionId: 'missing', environment: 'live', trigger: 'deploy', occurredAt: '2025-01-01T00:00:00Z', previewAvailability: 'unavailable' },
      { versionId: 'unknown', environment: 'simulation', trigger: 'edit', occurredAt: '2024-01-01T00:00:00Z', previewAvailability: 'unknown' },
    ] };
    if (path.includes('/v1/preview')) return { previewUrl: 'http://127.0.0.1:1234/secret' };
    throw new Error('unavailable');
  } };
  const value = { client, config: { baseUrl: '', token: '', provider: '' }, setConfig() {}, sessionId: '', setSessionId() {} };
  root = createRoot(dom.window.document.getElementById('root')!);
  await act(async () => { root!.render(createElement(DaemonContext.Provider, { value: value as never }, createElement(AppPage))); });
  const hostedButton = (version: string) => Array.from(dom!.window.document.querySelectorAll(`[data-version="${version}"] button`)).find(button => button.textContent === 'Open hosted preview') as HTMLButtonElement | undefined;
  const first = hostedButton('v1')!;
  await act(async () => first.click());
  expect(calls).toContain('POST /v1/apps/notes/versions/v1/preview?environment=simulation');
  expect(opened).toEqual(['http://127.0.0.1:1234/secret']);
  expect(dom.window.document.querySelector('[data-version="missing"] [role="status"]')?.textContent).toBe('Preview unavailable');
  expect(hostedButton('missing')).toBeUndefined();
  expect(dom.window.document.querySelector('[data-version="unknown"]')?.textContent).toContain('Preview availability unknown');
  const unknown = hostedButton('unknown')!;
  await act(async () => unknown.click());
  expect(dom.window.document.querySelector('[data-version="unknown"] [role="alert"]')?.textContent).toBe('Could not open preview. Try again.');
});

test('the version screenshot remains available alongside the hosted preview', async () => {
  dom = new JSDOM('<!doctype html><div id="root"></div>', { url: 'http://localhost/app/apps/detail/?id=notes', pretendToBeVisual: true });
  for (const key of keys) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value: key === 'window' ? dom.window : (dom.window as unknown as Record<string, unknown>)[key] });
  const client = { fetchJson: async (path: string) => {
    if (path === '/v1/apps') return { apps: [{ slug: 'notes', name: 'Notes' }] };
    if (path === '/v1/apps/notes/versions') return { versions: [{ versionId: 'v1', environment: 'simulation', trigger: 'edit', occurredAt: '2026-01-01T00:00:00Z', previewAvailability: 'available' }] };
    if (path === '/v1/apps/notes/version-preview?version=v1&environment=simulation') return { image: 'aGVsbG8=' };
    throw new Error('unavailable');
  } };
  const value = { client, config: { baseUrl: '', token: '', provider: '' }, setConfig() {}, sessionId: '', setSessionId() {} };
  root = createRoot(dom.window.document.getElementById('root')!);
  await act(async () => { root!.render(createElement(DaemonContext.Provider, { value: value as never }, createElement(AppPage))); });
  const button = [...dom.window.document.querySelectorAll('button')].find(item => item.textContent === 'Open preview' && !item.closest('[data-version]'));
  expect(button).toBeDefined();
  await act(async () => button!.click());
  expect(dom.window.document.querySelector('[role="dialog"] img')?.getAttribute('src')).toBe('data:image/png;base64,aGVsbG8=');
});

test('a Korean screen says every state, the versions and the changed files in Korean; an English one has no Korean', async () => {
  const states = [['draft', '초안', 'Draft'], ['live', '공개 중', 'Live'], ['paused', '자는 중', 'Asleep'], ['trashed', '보관함', 'Archived'], ['purged', '완전히 지움', 'Deleted for good']] as const;
  for (const language of ['ko-KR', 'en-US']) for (const [status, korean, english] of states) {
    dom = new JSDOM('<!doctype html><div id="root"></div>', { url: 'http://localhost/app/apps/app/?id=notes', pretendToBeVisual: true });
    Object.defineProperty(dom.window.navigator, 'language', { value: language });
    for (const key of keys) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value: key === 'window' ? dom.window : (dom.window as unknown as Record<string, unknown>)[key] });
    const client = { fetchJson: async (path: string) => path === '/v1/apps' ? { apps: [{ slug: 'notes', name: 'Notes', lifecycle: { status, currentVersion: 'v2' } }] } : { versions: [
      { versionId: 'v2', environment: 'live', trigger: 'edit', occurredAt: '2026-01-01T00:00:00Z', previewAvailability: 'available', note: { sentence: 'List tidied', counts: { added: 1, changed: 2, removed: 0 }, files: [{ path: 'page.ts', kind: 'changed' }] } },
      { versionId: 'v3', environment: 'simulation', trigger: 'edit', occurredAt: '2026-01-02T00:00:00Z', fingerprint: 'f', receiptId: 'r' },
    ] } };
    const value = { client, config: { baseUrl: '', token: '', provider: '' }, setConfig() {}, sessionId: '', setSessionId() {} };
    root = createRoot(dom.window.document.getElementById('root')!);
    await act(async () => { root!.render(createElement(DaemonContext.Provider, { value: value as never }, createElement(AppPage))); });
    const text = dom.window.document.body.textContent ?? '', ko = language === 'ko-KR';
    const wanted = ko ? [`상태: ${korean}`, `지금 공개된 판: ${status === 'live' ? 'v2' : '없음'}`, '올릴 판으로 고르기', '추가 1 · 변경 2 · 삭제 0', '변경: page.ts', ...(status === 'live' ? ['v2 · 공개 중'] : [])]
      : [`Status: ${english}`, `Live version: ${status === 'live' ? 'v2' : 'None'}`, 'Choose this version to publish', '1 added · 2 changed · 0 removed', 'changed: page.ts'];
    for (const line of wanted) expect(text).toContain(line);
    if (!ko) expect(text).not.toMatch(/[가-힣]/u);
    await act(async () => root?.unmount()); root = undefined;
  }
});
