// APPS-CARD-PHONE-REST-C1 — exercise the real PWA app list, app page, and preview at a phone width.
import { strict as assert } from 'node:assert';
import { createRequire } from 'node:module';
import { parseHTML } from 'linkedom';
import type { SimWorldScenario } from '../types.js';

const requirePwa = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));

const phoneControls = (host: HTMLElement): void => {
  for (const element of host.querySelectorAll('button, a, select, input')) {
    const className = element.getAttribute('class') ?? '';
    assert.match(className, /(?:min-h-11|min-h-12|h-11|h-12)/, `phone control lacks a 44pt class: ${element.outerHTML}`);
  }
};
const noCutWords = (host: HTMLElement): void => {
  for (const element of host.querySelectorAll('h1, h2, h3, p, strong, a, button, label, option')) {
    const className = element.getAttribute('class') ?? '';
    assert.doesNotMatch(className, /(?:truncate|line-clamp|text-ellipsis)/, `phone text may clip words: ${element.outerHTML}`);
  }
};

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'APPS-CARD-PHONE-REST-C1',
  title: 'Apps list, app page, and preview fit a phone',
  async run(ctx) {
    for (const file of ['apps/pwa/src/components/apps/AppsView.tsx', 'apps/pwa/src/components/apps/RunnableAppCard.tsx', 'apps/pwa/src/components/apps/InstantApps.tsx', 'apps/pwa/src/components/apps/InstantAppView.tsx', 'apps/pwa/src/components/my-apps/AppPage.tsx']) ctx.recorder.event('product', { file, bytes: ctx.readProduct(file).length });
    const { window } = parseHTML('<!doctype html><html><body><div id="root"></div></body></html>');
    const globals = globalThis as Record<string, unknown>;
    const saved = new Map<string, PropertyDescriptor | undefined>();
    for (const [key, value] of Object.entries({ window: Object.assign(window, { innerWidth: 390 }), document: window.document,
      HTMLElement: window.HTMLElement, Node: window.Node, Event: window.Event, IS_REACT_ACT_ENVIRONMENT: true })) {
      saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
      Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    }
    const { createElement } = requirePwa('react');
    const { act } = requirePwa('react');
    const { createRoot } = requirePwa('react-dom/client');
    const { DaemonContext } = await import('../../../../apps/pwa/src/components/providers/DaemonProvider.js');
    const { AppsView } = await import('../../../../apps/pwa/src/components/apps/AppsView.js');
    const { AppPage } = await import('../../../../apps/pwa/src/components/my-apps/AppPage.js');
    const { InstantAppView } = await import('../../../../apps/pwa/src/components/apps/InstantAppView.js');
    const host = window.document.getElementById('root')!;
    const app = { id: 'phone-notes', name: 'Phone Notes With A Long Name', icon: '📝', publisher: 'Elanous', description: 'Write notes without losing words on a narrow screen.', verified: true, source: 'mine', installed: true, permissions: [], consent: 'Uses nothing on this computer.', needsConsent: false, entry: 'https://phone-notes.example.test/' };
    const rows = [{ id: 'mine', label: 'My apps', empty: 'No apps yet.', apps: [app] }, { id: 'shared', label: 'Shared with you', empty: 'Nothing yet.', apps: [] }, { id: 'market', label: 'Marketplace', empty: 'None.', apps: [] }];
    const daemon = { client: { fetchResponse: async (path: string) => path.startsWith('/v1/apps/catalog') ? new Response(JSON.stringify({ rows })) : new Response('{}'),
      fetchJson: async (path: string) => {
        if (path === '/v1/apps') return { apps: [{ slug: 'phone-notes', name: 'Phone Notes With A Long Name', runtimeLocation: 'this computer', production: { status: 'live', href: 'https://phone-notes.example.test/' }, simulation: { href: 'https://phone-notes-sim.example.test/', receipts: [] }, lifecycle: { status: 'live', currentVersion: 'v2' } }] };
        if (path.endsWith('/versions')) return { versions: [{ versionId: 'v2', occurredAt: '2026-12-30T00:00:00Z', trigger: 'edit', environment: 'live' }] };
        throw new Error(`unexpected ${path}`);
      } }, config: { baseUrl: '', token: '', provider: '' }, setConfig() {}, sessionId: '', setSessionId() {} };
    const render = (child: unknown) => createElement(DaemonContext.Provider, { value: daemon }, child as never);
    const root = createRoot(host);
    try {
      await act(async () => { root.render(render(createElement(AppsView, { viewer: { memberId: 'owner', plan: 'free', entitlements: {} } }))); });
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 10)); });
      assert.ok(host.querySelector('[data-elanous-app-card="phone-notes"]'), 'real Apps list did not render its card');
      phoneControls(host); noCutWords(host);
      ctx.recorder.event('phone.list', { width: 390, card: 'phone-notes' });

      Object.defineProperty(window, 'location', { configurable: true, value: { search: '?id=phone-notes' } });
      await act(async () => { root.render(render(createElement(AppPage))); });
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 10)); });
      assert.ok(host.querySelector('[data-elanous-app-detail]'), 'real app detail did not render');
      assert.match(host.textContent ?? '', /Phone Notes With A Long Name/);
      phoneControls(host); noCutWords(host);
      ctx.recorder.event('phone.detail', { width: 390, app: 'phone-notes' });

      const previewReads: string[] = [];
      const previewClient = { fetchJson: async (path: string) => { previewReads.push(path); return { app: { slug: 'phone-notes', title: 'Phone Notes Preview', current: 2, versions: [{ n: 1, at: '2026-12-29' }, { n: 2, at: '2026-12-30' }] }, page: '<!doctype html><html><body><h1>Notes preview</h1><p>Words remain readable.</p></body></html>' }; }, fetchResponse: async () => new Response('{}') };
      await act(async () => { root.render(createElement(InstantAppView, { client: previewClient, slug: 'phone-notes', onClose: () => undefined })); });
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 10)); });
      assert.ok(host.querySelector('[data-elanous-instant-app="phone-notes"]'), 'real preview did not render');
      phoneControls(host); noCutWords(host);
      assert.deepStrictEqual(previewReads, ['/v1/instant-apps/phone-notes']);
      ctx.recorder.event('phone.preview', { width: 390, app: 'phone-notes', srcDocContains: 'Words remain readable' });
      return { ok: true };
    } finally {
      root.unmount();
      for (const [key, descriptor] of saved) {
        if (descriptor) Object.defineProperty(globals, key, descriptor);
        else delete globals[key];
      }
    }
  },
}];
