import { createElement } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import HomePage from '../app/home/page';
import { DaemonContext } from '../components/providers/DaemonProvider';
import { DaemonClient } from './daemon-client';
import { setDebugEnabled } from './debug';

// Simulate the browser clock and network, but enter through the real Home page and daemon client.
export async function runHomeLoadingScene(): Promise<string[]> {
  const priorWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
  const priorFetch = globalThis.fetch;
  const priorAct = Object.getOwnPropertyDescriptor(globalThis, 'IS_REACT_ACT_ENVIRONMENT');
  let now = 0;
  let nextTimer = 0;
  const timers = new Map<number, { at: number; run: () => void }>();
  const schedule = (run: () => void, delay: number) => { const id = ++nextTimer; timers.set(id, { at: now + delay, run }); return id; };
  const advance = async (target: number) => {
    for (;;) {
      const next = [...timers.entries()].filter(([, timer]) => timer.at <= target).sort((a, b) => a[1].at - b[1].at)[0];
      if (!next) break;
      now = next[1].at;
      timers.delete(next[0]);
      await act(async () => next[1].run());
    }
    now = target;
  };
  let tree: ReactTestRenderer | undefined;
  let requests = 0;
  let mode: 'slow' | 'refuse' | 'broken' | 'out-of-order' = 'slow';
  const failures: string[] = [];
  const response = (value: unknown) => new Response(JSON.stringify(value), { headers: { 'content-type': 'application/json' } });
  const home = { ok: true, at: '2026-12-23T00:00:00Z', needsYou: { source: 'decisions', ok: true, items: [], total: 0 }, working: { workers: { source: 'workers', ok: true, items: [], total: 0 }, elans: { source: 'elans', ok: true, items: [], total: 0 } }, noticed: { source: null, ok: true, items: [], total: 0 } };
  try {
    Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', { configurable: true, value: true });
    Object.defineProperty(globalThis, 'window', { configurable: true, value: { location: { hash: '' }, setTimeout: schedule, clearTimeout: (id: number) => timers.delete(id), addEventListener: () => {}, removeEventListener: () => {} } });
    setDebugEnabled(false);
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const path = new URL(String(input)).pathname;
      if (path === '/v1/desktop/home') {
        requests++;
        if (mode === 'refuse') throw new Error('connection refused');
        if (mode === 'broken') return new Response('{broken', { headers: { 'content-type': 'application/json' } });
        if (mode === 'out-of-order') return await new Promise<Response>((resolve, reject) => {
          if (requests === 1) schedule(() => reject(new Error('late failure')), 20_000);
          else schedule(() => resolve(response(home)), 1_000);
        });
        return await new Promise<Response>(resolve => schedule(() => resolve(response(home)), 15_000));
      }
      if (path === '/v1/usage') return response({ ok: true, rows: [] });
      if (path === '/v1/projects') return response({ projects: [] });
      if (path === '/v1/sessions/store') return response({ sessions: [] });
      if (path === '/v1/desktop/active-project') return response({ projectId: null, at: null });
      throw new Error(`unexpected request ${path}`);
    }) as typeof fetch;
    const config = { baseUrl: 'http://127.0.0.1:1', token: '', provider: '' };
    const client = new DaemonClient(config);
    const value = { config, client, setConfig: () => {}, sessionId: '', setSessionId: () => {}, daemonAvailable: false };
    const text = () => JSON.stringify(tree!.toJSON());
    const checkLoading = (when: string) => {
      if (!text().includes('Looking at what is going on…') || text().includes("Can't reach Elanous")) failures.push(`${when}: expected loading without offline: ${text()}`);
    };
    await act(async () => { tree = create(createElement(DaemonContext.Provider, { value }, createElement(HomePage))); });
    checkLoading('0s');
    await advance(4_000);
    checkLoading('4s');
    if (requests !== 2) failures.push(`expected two home requests, got ${requests}`);
    await advance(14_999);
    checkLoading('14999ms');
    await advance(15_000);
    if (!text().includes('Elanous is running') || text().includes("Can't reach Elanous")) failures.push(`15s: first answer not shown: ${text()}`);
    await advance(19_000);
    await act(async () => { tree!.unmount(); });
    tree = undefined;
    mode = 'refuse';
    await act(async () => { tree = create(createElement(DaemonContext.Provider, { value }, createElement(HomePage))); });
    if (!text().includes("Can't reach Elanous")) failures.push(`refused: expected offline: ${text()}`);
    await act(async () => { tree!.unmount(); });
    tree = undefined;
    mode = 'broken';
    await act(async () => { tree = create(createElement(DaemonContext.Provider, { value }, createElement(HomePage))); });
    if (!text().includes("Can't reach Elanous")) failures.push(`broken response: expected failure: ${text()}`);
    await act(async () => { tree!.unmount(); });
    tree = undefined;
    mode = 'out-of-order';
    requests = 0;
    const start = now;
    await act(async () => { tree = create(createElement(DaemonContext.Provider, { value }, createElement(HomePage))); });
    await advance(start + 5_000);
    if (!text().includes('Elanous is running')) failures.push(`later request did not finish while first hung: ${text()}`);
    await advance(start + 20_000);
    if (!text().includes('Elanous is running') || text().includes("Can't reach Elanous")) failures.push(`late failure overwrote newer answer: ${text()}`);
    return failures;
  } finally {
    if (tree) await act(async () => tree!.unmount());
    globalThis.fetch = priorFetch;
    if (priorWindow) Object.defineProperty(globalThis, 'window', priorWindow); else Reflect.deleteProperty(globalThis, 'window');
    if (priorAct) Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', priorAct); else Reflect.deleteProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT');
    setDebugEnabled(true);
  }
}
