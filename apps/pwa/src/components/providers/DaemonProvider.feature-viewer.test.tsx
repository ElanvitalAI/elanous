import { expect, test } from 'bun:test';
import { act, createElement } from 'react';
import { parseHTML } from 'linkedom';
import { DaemonProvider, useDaemon } from './DaemonProvider';
import type { FeatureViewer } from '../../../../../src/members/feature-access-rules';

test('membership refreshes on focus and configuration changes, at most every 15 minutes otherwise, keeping equal viewer identity', async () => {
  const original = { window: globalThis.window, document: globalThis.document, localStorage: globalThis.localStorage,
    navigator: globalThis.navigator, fetch: globalThis.fetch, setInterval: globalThis.setInterval, clearInterval: globalThis.clearInterval,
    act: (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT };
  const { window } = parseHTML('<html><body><div id="root"></div></body></html>');
  const storage = new Map<string, string>([['elanous.nexus.baseUrl', 'http://localhost:31415'], ['elanous.daemon.token', 'first']]);
  const localStorage = { getItem: (key: string) => storage.get(key) ?? null, setItem: (key: string, value: string) => { storage.set(key, value); }, removeItem: (key: string) => { storage.delete(key); } };
  Object.assign(window, { localStorage, location: { origin: 'http://localhost:3000', hostname: 'localhost', protocol: 'http:', port: '3000' } });
  Object.assign(globalThis, { window, document: window.document, localStorage, navigator: { userAgent: 'test' } });
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const intervals: Array<{ callback: () => void; ms: number }> = [];
  globalThis.setInterval = ((callback: () => void, ms: number) => { intervals.push({ callback, ms }); return intervals.length as never; }) as typeof setInterval;
  globalThis.clearInterval = (() => {}) as typeof clearInterval;
  let events: ReadableStreamDefaultController<Uint8Array> | undefined;
  const streams: ReadableStreamDefaultController<Uint8Array>[] = [];
  let calls = 0, viewer: FeatureViewer | undefined, setConfig: ReturnType<typeof useDaemon>['setConfig'] | undefined;
  globalThis.fetch = (async (input: string | URL | Request) => {
    if (String(input).includes('/v1/events')) return new Response(new ReadableStream<Uint8Array>({ start(controller) { events = controller; streams.push(controller); } }));
    if (String(input).includes('/v1/feature-viewer')) { calls++; return Response.json({ member: true, company: false, memberUntil: Date.now() + 600000 }); } // 출처: ten-minute test membership.
    return Response.json({ ok: true });
  }) as unknown as typeof fetch;
  function Probe() { const daemon = useDaemon(); viewer = daemon.featureViewer; setConfig = daemon.setConfig; return null; }
  const { createRoot } = await import('react-dom/client');
  const root = createRoot(window.document.getElementById('root')!);
  try {
    await act(async () => { root.render(createElement(DaemonProvider, null, createElement(Probe))); });
    expect(calls).toBe(1);
    const first = viewer;
    const timer = intervals.find(item => item.ms === 15 * 60 * 1000); // 출처: director requested 15-minute refresh interval.
    expect(timer).toBeDefined();
    await act(async () => { timer!.callback(); });
    expect(calls).toBe(2); expect(viewer).toBe(first);
    await act(async () => { window.dispatchEvent(new window.Event('focus')); });
    expect(calls).toBe(3); expect(viewer).toBe(first);
    await act(async () => { window.dispatchEvent(new window.Event('elanous:member-session-changed')); });
    expect(calls).toBe(4); expect(viewer).toBe(first);
    await act(async () => { events!.enqueue(new TextEncoder().encode('event: config.changed\ndata: {\"detail\":{\"section\":\"feature-viewer\"}}\n\n')); });
    expect(calls).toBe(5); expect(viewer).toBe(first);
    await act(async () => { setConfig!({ token: 'second' }); });
    expect(calls).toBe(6);
  } finally {
    for (const stream of streams) { try { stream.close(); } catch { /* already closed */ } }
    await act(async () => root.unmount());
    const { act: _act, ...globals } = original;
    Object.assign(globalThis, globals);
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = original.act;
  }
});
