import { afterEach, expect, test } from 'bun:test';
import { JSDOM } from 'jsdom';
import { act, type ComponentProps } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { DaemonContext } from '@/components/providers/DaemonProvider';
import { ThemeProvider } from '@/components/providers/ThemeProvider';
import { DaemonClient } from '@/lib/daemon-client';
import { SettingsPanel } from './SettingsPanel';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const keys = ['window', 'document', 'navigator', 'localStorage', 'sessionStorage', 'location', 'HTMLElement', 'Element', 'Node', 'Event', 'CustomEvent', 'StorageEvent', 'fetch'] as const;
const saved = Object.fromEntries(keys.map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
let root: Root | undefined;
afterEach(async () => {
  if (root) await act(async () => { root!.unmount(); });
  root = undefined;
  for (const key of keys) { const old = saved[key]; if (old) Object.defineProperty(globalThis, key, old); else delete (globalThis as Record<string, unknown>)[key]; }
});

const base = 'http://localhost:9443';
const seen = (more: object) => ({ ts: 1, path: '/v1/tools', ok: true, reason: 'same-origin', sfs: 'same-origin', origin: null, host: null, ...more });
const entries = [
  seen({ ts: 1, origin: 'https://app.example', host: 'nexus.example:8443' }),
  seen({ ts: 2, sfs: 'brand-new-word', origin: 'http://192.0.2.7:9443', host: '192.0.2.7:9443' }),
  seen({ ts: 3, sfs: '', origin: '', host: null }),
];

/** The three columns Fetch site, Origin, Host of the real settings page, newest request first. */
async function trace(language: string): Promise<string[][]> {
  const dom = new JSDOM('<!doctype html><div id="r"></div>', { url: `${base}/settings`, pretendToBeVisual: true });
  const answer = (async (input: RequestInfo | URL) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url.endsWith('/v1/health')) return Response.json({ ok: true });
    if (url.endsWith('/v1/diag/auth-trace')) return Response.json({ entries });
    return new Response('not here', { status: 404 });
  }) as typeof fetch;
  Object.defineProperty(dom.window, 'matchMedia', { value: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }) });
  for (const key of keys) {
    const value = key === 'window' ? dom.window : key === 'fetch' ? answer : key === 'navigator' ? { userAgent: 'test', platform: 'test', language }
      : (dom.window as unknown as Record<string, unknown>)[key];
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  }
  const config = { baseUrl: base, token: '', provider: '' };
  const value: ComponentProps<typeof DaemonContext.Provider>['value'] = { config, setConfig() {}, client: new DaemonClient(config), sessionId: '', setSessionId() {} };
  root = createRoot(dom.window.document.getElementById('r')!);
  await act(async () => { root!.render(<ThemeProvider><DaemonContext.Provider value={value}><SettingsPanel /></DaemonContext.Provider></ThemeProvider>); });
  const rows = () => [...dom.window.document.querySelectorAll('td')].filter((cell) => cell.textContent === '/v1/tools').map((cell) => cell.parentElement!);
  for (let i = 0; i < 100 && !rows().length; i += 1) await act(async () => { await new Promise((done) => setTimeout(done, 20)); }); // wait-reason: the page asks for its health first and for the trace after it
  return rows().map((row) => [...row.querySelectorAll('td')].slice(4).map((cell) => cell.textContent ?? ''));
}

test('the sign-in trace shows the real origin and host, in Korean and in English', async () => {
  expect(await trace('ko-KR')).toEqual([
    ['제공되지 않음', '제공되지 않음', '제공되지 않음'],
    ['brand-new-word', 'http://192.0.2.7:9443', '192.0.2.7:9443'],
    ['같은 출처', 'https://app.example', 'nexus.example:8443'],
  ]);
  await act(async () => { root!.unmount(); });
  root = undefined;
  expect((await trace('en-US'))[2]).toEqual(['same-origin', 'https://app.example', 'nexus.example:8443']);
}, 30_000);
