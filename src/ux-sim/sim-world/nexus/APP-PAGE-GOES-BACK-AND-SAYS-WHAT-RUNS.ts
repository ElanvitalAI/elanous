// The one-page portion: press the real app view's Back button through the shipped route.
import { strict as assert } from 'node:assert';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { createInstantAppStore } from '../../../instant-apps/store.js';
import { instantAppsPolicy } from '../../../instant-apps/abilities.js';
import { handleInstantApps } from '../../../instant-apps/routes.js';
import type { SimWorldScenario } from '../types.js';

const pwa = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'APP-PAGE-GOES-BACK-AND-SAYS-WHAT-RUNS',
  title: 'A one-page app reports a failed version change',
  async run(ctx) {
    const store = createInstantAppStore(join(ctx.universeRoot, 'instant-apps'), instantAppsPolicy());
    assert.equal(store.save('booking', 'Booking', '<html>First</html>').ok, true);
    assert.equal(store.save('booking', 'Booking', '<html>Second</html>').ok, true);
    let fail = true;
    const device = { ...store, use: (...args: Parameters<typeof store.use>) => fail ? null : store.use(...args) };
    const keys = ['window', 'document', 'navigator', 'HTMLElement', 'Element', 'Node', 'Event', 'IS_REACT_ACT_ENVIRONMENT'];
    const previous = Object.fromEntries(keys.map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
    const { JSDOM } = pwa('jsdom');
    const dom = new JSDOM('<!doctype html><div id="root"></div>', { url: 'http://localhost/app/apps/run/?app=booking', pretendToBeVisual: true });
    let root: { render(node: unknown): void; unmount(): void } | undefined;
    try {
      for (const key of keys.slice(0, -1)) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value: key === 'window' ? dom.window : dom.window[key] });
      Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', { configurable: true, writable: true, value: true });
      const { act, createElement } = pwa('react');
      const { createRoot } = pwa('react-dom/client');
      const { InstantAppView } = await import('../../../../apps/pwa/src/components/apps/InstantAppView.js');
      const client = {
        async fetchResponse(path: string, init?: RequestInit) { return handleInstantApps(new Request(`http://localhost${path}`, init), device, {} as never); },
        async fetchJson(path: string, init?: RequestInit) {
          const response = await this.fetchResponse(path, init);
          const body = await response.json() as { error?: string };
          if (!response.ok) throw new Error(body.error ?? `HTTP ${response.status}`);
          return body;
        },
      };
      root = createRoot(dom.window.document.getElementById('root'));
      await act(async () => { root!.render(createElement(InstantAppView, { client, slug: 'booking' })); });
      const back = dom.window.document.querySelector('[data-elanous-instant-app-back]');
      assert.ok(back, 'Back button is offered');
      await act(async () => { back.click(); });
      assert.equal(store.read('booking')?.current, 2);
      assert.ok(dom.window.document.querySelector('[role="alert"]')?.textContent.includes('Could not change the version.'));
      assert.ok(dom.window.document.querySelector('iframe')?.getAttribute('srcdoc')?.includes('Second'));
      fail = false;
      await act(async () => { back.click(); });
      assert.equal(store.read('booking')?.current, 1);
      assert.equal(dom.window.document.querySelector('[role="alert"]'), null);
      assert.ok(dom.window.document.querySelector('iframe')?.getAttribute('srcdoc')?.includes('First'));
      await act(async () => root!.unmount()); root = undefined;
      ctx.recorder.event('back', { failedVersion: 2, liveAfterRetry: 1 });
      return { ok: true };
    } finally {
      if (root) root.unmount();
      dom.window.close();
      for (const key of keys) { const descriptor = previous[key]; if (descriptor) Object.defineProperty(globalThis, key, descriptor); else delete (globalThis as Record<string, unknown>)[key]; }
    }
  },
}];
