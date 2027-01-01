// Partial APPS-CARD-IN-CHAT evidence: the existing instant-page chat card keeps its own version.
import { strict as assert } from 'node:assert';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { parseHTML } from 'linkedom';
import { createInstantAppStore } from '../../../instant-apps/store.js';
import { instantAppsPolicy } from '../../../instant-apps/abilities.js';
import { handleInstantApps } from '../../../instant-apps/routes.js';
import { routeRequest } from '../../../nexus/api/http-server.js';
import { createDevProxyRuntimeRef } from '../../../nexus/api/admin-dev-proxy.js';
import { runAppBuild } from '../../../agent/app-build-plugin.js';
import { APP_BUILD_CATALOG_NODES } from '../../../graph-runner/app-build/catalog-node-wrappers.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const requirePwa = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'APPS-CARD-IN-CHAT-REST-OPEN', title: 'Archived chat card offers restore',
  async run(ctx) {
    const { window } = parseHTML('<html><body><div id="root"></div></body></html>');
    const globals = { window, document: window.document, HTMLElement: window.HTMLElement, Node: window.Node, Event: window.Event, IS_REACT_ACT_ENVIRONMENT: true };
    const previous = Object.fromEntries(Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
    for (const [key, value] of Object.entries(globals)) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    let tree: { unmount(): void } | undefined;
    const store = createInstantAppStore(join(ctx.universeRoot, `chat-pages-${ctx.seed}`), instantAppsPolicy());
    const first = '<html><head><meta name="elanous-app" content="notes"><title>Notes</title></head><body>first page</body></html>';
    const second = '<html><head><meta name="elanous-app" content="notes"><title>Notes</title></head><body>second page</body></html>';
    try {
      for (const file of ['apps/pwa/src/components/chat/blocks/InstantAppCard.tsx', 'apps/pwa/src/components/apps/InstantAppView.tsx', 'src/agent/app-build-plugin.ts', 'apps/pwa/src/lib/chat-runtime.ts', 'apps/pwa/src/components/chat/blocks/MyAppChatCard.tsx']) ctx.recorder.event('product', { file, bytes: ctx.readProduct(file).length });
      const { createElement, act } = requirePwa('react');
      const { createRoot } = requirePwa('react-dom/client');
      const { DaemonContext } = await import('../../../../apps/pwa/src/components/providers/DaemonProvider.js');
      const { InstantAppCard } = await import('../../../../apps/pwa/src/components/chat/blocks/InstantAppCard.js');
      const { instantAppOf } = await import('../../../../apps/pwa/src/lib/instant-app.js');
      assert.equal(store.save('notes', 'Notes', first).ok, true);
      assert.equal(store.save('notes', 'Notes', second).ok, true);
      const paths: string[] = [];
      const client = { fetchJson: async (path: string, init?: RequestInit) => {
        paths.push(path);
        const response = await handleInstantApps(new Request(`http://localhost${path}`, init), store, {} as never);
        if (!response.ok) throw new Error(`request failed: ${response.status}`);
        return response.json();
      } };
      const daemon = { client, config: { baseUrl: '', token: '', provider: '' }, setConfig() {}, sessionId: '', setSessionId() {} };
      const host = window.document.getElementById('root')!;
      const root = createRoot(host); tree = root;
      await act(async () => { root.render(createElement(DaemonContext.Provider, { value: daemon }, createElement(InstantAppCard, { block: instantAppOf(first), code: null }))); });
      assert.match(host.textContent ?? '', /Notes/, 'Expected the old chat card title Notes');
      const button = host.querySelector('[data-elanous-instant-app-open]') as HTMLButtonElement | null;
      assert.ok(button && !button.disabled, 'Expected a usable old chat open button');
      await act(async () => { button.click(); });
      const frame = window.document.querySelector('iframe');
      assert.ok(frame, 'Expected the page to open in the chat');
      const page = frame.getAttribute('srcDoc') ?? '';
      assert.match(page, /first page/, `Expected first page in preview; observed ${page}`);
      assert.ok(paths.includes('/v1/instant-apps/notes?v=1'), `Expected version 1 read; observed ${JSON.stringify(paths)}`);
      assert.equal(store.read('notes')?.current, 2, 'Expected preview not to change current version');
      ctx.recorder.event('partial-preview', { version: 1, current: 2 });

      // Build completion → saved tool result → real owner-only card API → chat card.
      await act(async () => root.unmount());
      const build = await runAppBuild('app_build', { ask: 'Make notes' },
        { surface: 'tui', verifiedOwner: { id: 'owner', appSlug: 'notes' } },
        { requestConfirmation: async () => true, dispatchGraph: async () => ({ status: 'done', nodes: [
          { nodeId: APP_BUILD_CATALOG_NODES.at(-1)!.node, ok: true, executed: true, output: { ok: true, result: { status: 'published', publicUrl: 'https://notes.example.test' } } },
        ] }) });
      assert.equal(build.myApp, 'hosted:notes', `Expected build identity hosted:notes; observed ${build.myApp}`);
      const { pushToolCards } = await import('../../../../apps/pwa/src/lib/chat-runtime.js');
      const blocks: import('../../../../apps/pwa/src/lib/chat-message-types.js').ChatBlock[] = [];
      pushToolCards(blocks, { content: [{ type: 'text', text: JSON.stringify(build) }] });
      assert.deepEqual(blocks.filter(block => block.kind === 'my_app'), [{ kind: 'my_app', id: 'hosted:notes' }]);
      const { MyAppChatCard } = await import('../../../../apps/pwa/src/components/chat/blocks/MyAppChatCard.js');
      const { createAppLifecycleEvent } = await import('../../../nexus/apps/app-lifecycle-ledger.js');
      const created = createAppLifecycleEvent({ appId: 'notes', action: 'created', actor: 'user', environment: 'live' }, { id: () => 'create', now: () => new Date('2026-01-01T00:00:00Z') });
      const { createAppLifecycleStore } = await import('../../../nexus/apps/app-db.js');
      const ledger = createAppLifecycleStore(join(ctx.universeRoot, `chat-ledger-${ctx.seed}.sqlite`));
      ledger.appendEvent(created);
      const options = { metaApi: { bearerToken: 'test-owner', noAuth: false }, appCatalogRoot: join(ctx.universeRoot, `catalog-${ctx.seed}`),
        appHost: { handle: () => undefined, slugs: ['notes'], getManifest: () => ({ slug: 'notes', title: 'Notes' }) }, appLifecycleSnapshots: () => ledger.snapshots(),
        appVersionStore: () => ({ list: () => [], close() {} }), appPreviewUserSlug: 'owner' };
      let cardError = '';
      const cardClient = { fetchJson: async (path: string, init?: RequestInit) => {
        const response = await routeRequest(new Request(`http://localhost${path}`, { ...init, headers: { authorization: 'Bearer test-owner' } }), options as never, {} as never, null, createDevProxyRuntimeRef()).catch(error => { cardError = String(error); throw error; });
        if (!response?.ok) { cardError = `card request failed: ${response?.status} ${await response?.text()}`; throw new Error(cardError); }
        return response.json();
      } };
      const secondRoot = createRoot(host); tree = secondRoot;
      try {
        await act(async () => { secondRoot.render(createElement(DaemonContext.Provider, { value: { ...daemon, client: cardClient } }, createElement(MyAppChatCard, { id: 'hosted:notes' }))); });
        for (let i = 0; i < 20 && host.textContent?.includes('Loading app card'); i++) await act(async () => { await new Promise(resolve => setTimeout(resolve, 10)); });
        assert.match(host.textContent ?? '', /Notes/, `Expected current card title; observed ${host.textContent} ${cardError}`);
        assert.match(host.textContent ?? '', /draft/, `Expected draft state; observed ${host.textContent}`);
        assert.match(host.textContent ?? '', /https:\/\/notes-sim--owner\.elanous\.app/, `Expected preview address; observed ${host.textContent}`);
        ledger.appendEvent(createAppLifecycleEvent({ appId: 'notes', action: 'trashed', actor: 'user', environment: 'live' }, { id: () => 'trash', now: () => new Date('2026-01-02T00:00:00Z') }));
        await act(async () => { window.document.dispatchEvent(new window.Event('visibilitychange')); });
        for (let i = 0; i < 20 && !host.textContent?.includes('put-away'); i++) await act(async () => { await new Promise(resolve => setTimeout(resolve, 10)); });
        assert.match(host.textContent ?? '', /put-away/, `Expected refreshed put-away state; observed ${host.textContent}`);
        assert.deepEqual([...host.querySelectorAll('button, a')].map(el => el.textContent?.trim()), ['Restore'], 'Archived card offers restore only');
        await act(async () => { (host.querySelector('button') as HTMLButtonElement).click(); });
        assert.match(host.textContent ?? '', /Could not complete the action/, 'A refused restore is not success');
        assert.match(host.textContent ?? '', /put-away/, 'A refused restore remains put away');
      } finally { ledger.close(); }
      ctx.recorder.event('partial-build-card', { id: 'hosted:notes', refreshed: 'put-away' });
      return { ok: true };
    } catch (error) { return simWorldFailure(`Expected the older chat to open its own page; observed ${String(error)}`); }
    finally {
      if (tree) { const { act } = requirePwa('react'); await act(async () => tree!.unmount()); }
      for (const [key, descriptor] of Object.entries(previous)) { if (descriptor) Object.defineProperty(globalThis, key, descriptor); else delete (globalThis as Record<string, unknown>)[key]; }
    }
  },
}];
