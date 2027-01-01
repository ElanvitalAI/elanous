// Exercise the change route and the page view against the real versioned page route.
import { strictEqual, deepStrictEqual } from 'node:assert';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { createInstantAppStore } from '../../../instant-apps/store.js';
import { instantAppsPolicy } from '../../../instant-apps/abilities.js';
import { handleInstantApps } from '../../../instant-apps/routes.js';
import { handleMyApps } from '../../../app-card/routes.js';
import type { SimWorldScenario } from '../types.js';

const requirePwa = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'APPS-PREVIEW-VERSION-SNAPSHOT',
  title: 'The scene proves a selected app version stays in its preview',
  async run(ctx) {
    const store = createInstantAppStore(join(ctx.universeRoot, 'instant-apps'), instantAppsPolicy());
    strictEqual(store.save('booking', 'Booking', '<html><body>Version one</body></html>').ok, true);
    const response = await handleMyApps(new Request('http://localhost/v1/my-apps/change', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ sentence: 'Change Booking' }),
    }), {
      root: ctx.universeRoot, changePage: async () => '<html><body>Version two</body></html>',
      host: { slugs: [], getManifest: () => undefined }, lifecycles: () => [],
      versions: () => ({ list: () => [], get: () => null, checkpoint: () => { throw new Error('unexpected checkpoint'); }, close: () => {} }),
    });
    strictEqual(response.status, 201);
    const body = await response.json() as { result: { app: { previewAddress: string } } };
    strictEqual(body.result.app.previewAddress, '/app/apps/run/?app=booking&version=2');
    strictEqual(store.save('booking', 'Booking', '<html><body>Version three</body></html>').ok, true);
    const address = new URL(body.result.app.previewAddress, 'http://localhost');
    const slug = address.searchParams.get('app');
    const version = Number(address.searchParams.get('version'));
    const keys = ['window', 'document', 'navigator', 'HTMLElement', 'Element', 'Node', 'Event', 'IS_REACT_ACT_ENVIRONMENT'];
    const previous = Object.fromEntries(keys.map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
    const { JSDOM } = requirePwa('jsdom');
    const dom = new JSDOM('<!doctype html><div id="root"></div>', { url: address.href, pretendToBeVisual: true });
    let root: { render(node: unknown): void; unmount(): void } | undefined;
    try {
      for (const key of keys.slice(0, -1)) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value: key === 'window' ? dom.window : dom.window[key] });
      Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', { configurable: true, writable: true, value: true });
      const { act, createElement } = requirePwa('react');
      const { createRoot } = requirePwa('react-dom/client');
      const { InstantAppView } = await import('../../../../apps/pwa/src/components/apps/InstantAppView.js');
      const client = {
        async fetchResponse(path: string, init?: RequestInit) { return (await handleInstantApps(new Request(`http://localhost${path}`, init), store, {} as never))!; },
        async fetchJson(path: string, init?: RequestInit) {
          const res = await this.fetchResponse(path, init);
          const json = await res.json() as { error?: string };
          if (!res.ok) throw new Error(json.error ?? `HTTP ${res.status}`);
          return json;
        },
      };
      root = createRoot(dom.window.document.getElementById('root'));
      await act(async () => { root!.render(createElement(InstantAppView, { client, slug, version, linked: true })); });
      const frame = dom.window.document.querySelector('iframe');
      strictEqual(!!frame, true);
      strictEqual(frame!.getAttribute('srcdoc')?.includes('Version two'), true);
      strictEqual(frame!.getAttribute('srcdoc')?.includes('Version three'), false);
      await act(async () => root!.unmount());
      root = undefined;
      // The actual retention policy puts the selected version away.
      strictEqual(instantAppsPolicy().versions, 30);
      for (let n = 4; n <= 33; n++) strictEqual(store.save('booking', 'Booking', `<html><body>Version ${n}</body></html>`).ok, true);
      const retired = await client.fetchResponse('/v1/instant-apps/booking?v=2');
      strictEqual(retired.status, 404);
      deepStrictEqual(await retired.json(), { error: 'version-unavailable' });
      root = createRoot(dom.window.document.getElementById('root'));
      await act(async () => { root!.render(createElement(InstantAppView, { client, slug, version, linked: true })); });
      strictEqual(dom.window.document.querySelector('[role="alert"]')?.textContent.trim(), 'This version is unavailable. It may have been archived.');
      strictEqual(dom.window.document.querySelector('iframe'), null);
      await act(async () => root!.unmount());
      root = undefined;
    } finally {
      if (root) root.unmount();
      dom.window.close();
      for (const key of keys) { const descriptor = previous[key]; if (descriptor) Object.defineProperty(globalThis, key, descriptor); else delete (globalThis as Record<string, unknown>)[key]; }
    }
    ctx.recorder.event('version-preview', { version: 2, retired: 'unavailable' });
    return { ok: true };
  },
}];
