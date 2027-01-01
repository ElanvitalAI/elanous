import { JSDOM } from 'jsdom';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { InstantAppView, type AppClient } from './InstantAppView';

/** Exercise the view's frame bridge; jsdom supplies the browser, not the app's answers. */
export async function inspectChangePreview(address: string, fetchRoute: (path: string, init?: RequestInit) => Promise<Response>): Promise<string[]> {
  const failures: string[] = [];
  const check = (label: string, expected: unknown, observed: unknown) => {
    if (JSON.stringify(expected) !== JSON.stringify(observed)) failures.push(`${label}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(observed)}`);
  };
  const url = new URL(address, 'http://localhost');
  const slug = url.searchParams.get('app')!;
  const version = Number(url.searchParams.get('version'));
  const dom = new JSDOM('<!doctype html><div id="preview"></div><div id="live"></div>', { url: 'http://localhost/apps/', pretendToBeVisual: true });
  const keys = ['window', 'document', 'navigator', 'HTMLElement', 'Element', 'Node', 'Event', 'IS_REACT_ACT_ENVIRONMENT'] as const;
  const saved = new Map(keys.map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const key of keys) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value: key === 'IS_REACT_ACT_ENVIRONMENT' ? true : key === 'window' ? dom.window : (dom.window as unknown as Record<string, unknown>)[key] });
  const client: AppClient = {
    fetchResponse: fetchRoute,
    fetchJson: async <T,>(path: string, init?: RequestInit) => {
      const response = await fetchRoute(path, init);
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      return await response.json() as T;
    },
  };
  const previewRoot = createRoot(dom.window.document.getElementById('preview')!);
  const liveRoot = createRoot(dom.window.document.getElementById('live')!);
  const key = `elanous.instant-app.${slug}.reservations`;
  dom.window.localStorage.setItem(key, JSON.stringify(['Ada']));
  try {
    await act(async () => {
      previewRoot.render(createElement(InstantAppView, { client, slug, version, linked: true }));
      liveRoot.render(createElement(InstantAppView, { client, slug, linked: true }));
    });
    const previewFrame = dom.window.document.querySelector<HTMLIFrameElement>('#preview iframe')!;
    const liveFrame = dom.window.document.querySelector<HTMLIFrameElement>('#live iframe')!;
    check('preview page displayed', true, previewFrame.srcdoc.includes('Blue booking'));
    check('live page displayed', true, liveFrame.srcdoc.includes('Live booking'));
    let id = 0;
    async function ask(frame: HTMLIFrameElement, actName: string, data: Record<string, unknown>): Promise<unknown> {
      const frameWindow = frame.contentWindow!;
      let answer: { id: number; value?: unknown; error?: string } | undefined;
      frameWindow.postMessage = (message: unknown) => { answer = message as typeof answer; };
      const current = ++id;
      await act(async () => {
        dom.window.dispatchEvent(new dom.window.MessageEvent('message', { source: frameWindow, data: { elanous: 'ask', id: current, act: actName, data } }));
        await Promise.resolve();
      });
      if (!answer || answer.id !== current || answer.error) throw new Error(`frame ${actName}: ${JSON.stringify(answer)}`);
      return answer.value;
    }
    check('preview reads live data', ['Ada'], await ask(previewFrame, 'kept', { name: 'reservations' }));
    check('preview write acknowledged', true, await ask(previewFrame, 'keep', { name: 'reservations', value: ['Grace'] }));
    check('preview reads its write', ['Grace'], await ask(previewFrame, 'kept', { name: 'reservations' }));
    check('live view reads original data', ['Ada'], await ask(liveFrame, 'kept', { name: 'reservations' }));
    check('live storage unchanged', '["Ada"]', dom.window.localStorage.getItem(key));
  } finally {
    await act(async () => { previewRoot.unmount(); liveRoot.unmount(); });
    dom.window.close();
    for (const key of keys) {
      const descriptor = saved.get(key);
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete (globalThis as Record<string, unknown>)[key];
    }
  }
  return failures;
}
