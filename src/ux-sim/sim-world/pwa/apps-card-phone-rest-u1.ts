// A phone-sized Apps page opens the newest saved preview, including after a rollback.
import { strict as assert } from 'node:assert';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { parseHTML } from 'linkedom';
import { createInstantAppStore } from '../../../instant-apps/store.js';
import { handleInstantApps } from '../../../instant-apps/routes.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const requirePwa = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'APPS-CARD-PHONE-REST-U1', title: 'A phone opens the newest app preview',
  async run(ctx) {
    const { window } = parseHTML('<html><body><div id="root"></div></body></html>');
    Object.defineProperty(window, 'location', { configurable: true, value: { search: '' } });
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 390 });
    Object.defineProperty(window, 'matchMedia', { configurable: true, value: (query: string) => ({ matches: /max-width:\s*640px/.test(query), media: query, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, dispatchEvent: () => false, onchange: null }) });
    Object.defineProperty(window, 'navigator', { configurable: true, value: { language: 'en', platform: 'iPhone', userAgent: 'iPhone' } });
    const globals = { window, document: window.document, navigator: window.navigator, HTMLElement: window.HTMLElement, Node: window.Node, Event: window.Event, IS_REACT_ACT_ENVIRONMENT: true };
    const previous = Object.fromEntries(Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
    for (const [key, value] of Object.entries(globals)) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    let tree: { unmount(): void } | undefined;
    try {
      for (const file of ['apps/pwa/src/app/apps/page.tsx', 'apps/pwa/src/components/apps/InstantApps.tsx', 'apps/pwa/src/components/apps/InstantAppView.tsx', 'apps/pwa/src/components/my-apps/MyAppCard.tsx', 'apps/pwa/src/lib/screen-words.ts']) ctx.readProduct(file);
      const store = createInstantAppStore(join(ctx.universeRoot, `phone-apps-${ctx.seed}`), { pageBytes: 4096, versions: 5 });
      assert.equal(store.save('notes', 'Notes', '<html><body>OLD PHONE PREVIEW</body></html>').ok, true);
      assert.equal(store.save('notes', 'Notes', '<html><body>NEW PHONE PREVIEW</body></html>').ok, true);
      assert.equal(store.use('notes', 1)?.current, 1);
      const paths: string[] = [];
      const fetchResponse = async (path: string, init?: RequestInit) => {
        paths.push(path);
        if (path.startsWith('/v1/apps/catalog')) return new Response(JSON.stringify({ rows: [] }));
        return handleInstantApps(new Request(`http://localhost${path}`, init), store, {} as never);
      };
      const client = { fetchResponse, fetchJson: async (path: string, init?: RequestInit) => {
        const response = await fetchResponse(path, init);
        if (!response.ok) throw new Error(`request failed: ${response.status}`);
        return response.json();
      } };
      const { createElement, act } = requirePwa('react');
      const { createRoot } = requirePwa('react-dom/client');
      const { DaemonContext } = await import('../../../../apps/pwa/src/components/providers/DaemonProvider.js');
      const { default: AppsPage } = await import('../../../../apps/pwa/src/app/apps/page.js');
      const host = window.document.getElementById('root')!;
      const root = createRoot(host); tree = root;
      const daemon = { client, config: { baseUrl: '', token: '', provider: '' }, setConfig() {}, sessionId: '', setSessionId() {} };
      await act(async () => { root.render(createElement(DaemonContext.Provider, { value: daemon }, createElement(AppsPage))); });
      for (let i = 0; i < 30 && !host.querySelector('[data-elanous-instant-apps-open="notes"]'); i++) await act(async () => { await new Promise(resolve => setTimeout(resolve, 10)); });
      const button = host.querySelector('[data-elanous-instant-apps-open="notes"]') as HTMLButtonElement | null;
      assert.ok(button, 'Apps lists Notes');
      await act(async () => { button.click(); });
      for (let i = 0; i < 30 && !host.querySelector('iframe'); i++) await act(async () => { await new Promise(resolve => setTimeout(resolve, 10)); });
      const frame = host.querySelector('iframe');
      assert.ok(frame, 'opening Notes displays its preview');
      assert.match(frame.getAttribute('srcDoc') ?? '', /NEW PHONE PREVIEW/, 'preview is newest, not rolled-back version');
      assert.equal(store.read('notes')?.current, 1, 'preview does not change the active version');
      assert.equal(store.save('notes', 'Notes', '<html><body>REOPENED NEWEST PHONE PREVIEW</body></html>').ok, true);
      assert.equal(store.use('notes', 1)?.current, 1);
      await act(async () => { window.dispatchEvent(new window.Event('elanous-instant-app-reopen')); });
      for (let i = 0; i < 30 && !host.querySelector('iframe')?.getAttribute('srcDoc')?.includes('REOPENED NEWEST PHONE PREVIEW'); i++) await act(async () => { await new Promise(resolve => setTimeout(resolve, 10)); });
      assert.match(host.querySelector('iframe')?.getAttribute('srcDoc') ?? '', /REOPENED NEWEST PHONE PREVIEW/, 'retained view reopens the latest saved version');
      assert.equal(store.read('notes')?.current, 1, 'reopening does not change active version');
      await act(async () => root.unmount()); tree = undefined;
      const { InstantAppCard } = await import('../../../../apps/pwa/src/components/chat/blocks/InstantAppCard.js');
      const { instantAppOf } = await import('../../../../apps/pwa/src/lib/instant-app.js');
      const oldPage = '<html><head><meta name="elanous-app" content="notes"><title>Notes</title></head><body>OLD PHONE PREVIEW</body></html>';
      // Use a distinct card, saved twice, so the older chat still opens its own page.
      const first = oldPage.replaceAll('notes', 'card-notes');
      const second = first.replace('OLD PHONE PREVIEW', 'NEW PHONE PREVIEW');
      assert.equal(store.save('card-notes', 'Notes', first).ok, true);
      assert.equal(store.save('card-notes', 'Notes', second).ok, true);
      const cardRoot = createRoot(host); tree = cardRoot;
      await act(async () => { cardRoot.render(createElement(DaemonContext.Provider, { value: daemon }, createElement(InstantAppCard, { block: instantAppOf(first), code: null }))); });
      const card = host.querySelector('[data-elanous-instant-app-open]') as HTMLButtonElement | null;
      assert.ok(card && !card.disabled, 'older chat card stays available');
      await act(async () => { card.click(); });
      assert.match(window.document.querySelector('iframe')?.getAttribute('srcDoc') ?? '', /OLD PHONE PREVIEW/, 'older chat card keeps its own preview');
      assert.equal(store.read('card-notes')?.current, 2, 'older chat preview keeps newest active');
      ctx.recorder.event('phone-app-preview', { paths, newest: 2, active: 1 });
      return { ok: true };
    } catch (error) { return simWorldFailure(`phone Apps preview: ${String(error)}`); }
    finally {
      if (tree) { const { act } = requirePwa('react'); await act(async () => tree!.unmount()); }
      for (const [key, descriptor] of Object.entries(previous)) { if (descriptor) Object.defineProperty(globalThis, key, descriptor); else delete (globalThis as Record<string, unknown>)[key]; }
    }
  },
}];
