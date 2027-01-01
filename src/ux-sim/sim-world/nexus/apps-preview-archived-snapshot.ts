// Exercise a retired page version through Nexus and the actual preview view.
import { strictEqual, deepStrictEqual } from 'node:assert';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { createInstantAppStore } from '../../../instant-apps/store.js';
import { instantAppsPolicy } from '../../../instant-apps/abilities.js';
import { createDevProxyRuntimeRef } from '../../../nexus/api/admin-dev-proxy.js';
import { routeRequest } from '../../../nexus/api/http-server.js';
import type { SimWorldScenario } from '../types.js';

const requirePwa = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'APPS-PREVIEW-ARCHIVED-SNAPSHOT',
  title: 'The scene proves an unavailable preview snapshot is reported as archived',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'archived-preview');
    const store = createInstantAppStore(join(root, 'instant-apps'), instantAppsPolicy());
    strictEqual(store.save('booking', 'Booking', '<html><body>Old snapshot</body></html>').ok, true);
    // Retire the first revision using the shipped retention policy.
    for (let n = 0; n < instantAppsPolicy().versions; n++) {
      strictEqual(store.save('booking', 'Booking', `<html><body>Newer snapshot ${n}</body></html>`).ok, true);
    }
    const credential = crypto.randomUUID();
    const opts = { metaApi: { bearerToken: credential, noAuth: false }, appCatalogRoot: root } as never;
    const fetchResponse = async (path: string, init?: RequestInit) => (await routeRequest(
      new Request(`http://localhost${path}`, { ...init, headers: { authorization: `Bearer ${credential}` } }),
      opts, {} as never, null, createDevProxyRuntimeRef(),
    ))!;
    const response = await fetchResponse('/v1/instant-apps/booking?v=1');
    strictEqual(response.status, 404);
    deepStrictEqual(await response.json(), { error: 'version-unavailable' });
    const keys = ['window', 'document', 'navigator', 'HTMLElement', 'Element', 'Node', 'Event', 'IS_REACT_ACT_ENVIRONMENT'];
    const previous = Object.fromEntries(keys.map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
    const { JSDOM } = requirePwa('jsdom');
    const dom = new JSDOM('<!doctype html><div id="root"></div>', { url: 'http://localhost/app/apps/run/?app=booking&version=1', pretendToBeVisual: true });
    let renderRoot: { render(node: unknown): void; unmount(): void } | undefined;
    try {
      for (const key of keys.slice(0, -1)) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value: key === 'window' ? dom.window : dom.window[key] });
      Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', { configurable: true, writable: true, value: true });
      const { act, createElement } = requirePwa('react');
      const { createRoot } = requirePwa('react-dom/client');
      const { InstantAppView } = await import('../../../../apps/pwa/src/components/apps/InstantAppView.js');
      const client = { fetchResponse, async fetchJson(path: string, init?: RequestInit) {
        const res = await fetchResponse(path, init);
        const body = await res.json() as { error?: string };
        if (!res.ok) throw new Error(body.error ?? `HTTP ${res.status}`);
        return body;
      } };
      renderRoot = createRoot(dom.window.document.getElementById('root'));
      await act(async () => { renderRoot!.render(createElement(InstantAppView, { client, slug: 'booking', version: 1, linked: true })); });
      strictEqual(dom.window.document.querySelector('iframe'), null, 'a newer snapshot must not be shown');
      const message = dom.window.document.querySelector('[role="alert"]')?.textContent.trim() ?? '';
      ctx.recorder.event('retired-preview-message', { message });
      strictEqual(message, 'This version is unavailable. It may have been archived.');
      strictEqual(`${response.status}: ${message}`, '404: This version is unavailable. It may have been archived.');
      return { ok: true };
    } finally {
      if (renderRoot) renderRoot.unmount();
      dom.window.close();
      for (const key of keys) { const descriptor = previous[key]; if (descriptor) Object.defineProperty(globalThis, key, descriptor); else delete (globalThis as Record<string, unknown>)[key]; }
    }
  },
}];
