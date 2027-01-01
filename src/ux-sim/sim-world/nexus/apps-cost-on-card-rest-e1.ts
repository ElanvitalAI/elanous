// APPS-COST-ON-CARD-REST-E1 — Unreadable usage ledger says so on the card and the page still opens
import { strict as assert } from 'node:assert';
import { mkdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { parseHTML } from 'linkedom';
import { instantAppsPolicy } from '../../../instant-apps/abilities.js';
import { createInstantAppStore } from '../../../instant-apps/store.js';
import { handleInstantApps } from '../../../instant-apps/routes.js';
import { handleMyApps } from '../../../app-card/routes.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const requirePwa = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'APPS-COST-ON-CARD-REST-E1',
  title: 'Unreadable usage ledger says so on the card and the page still opens',
  async run(ctx) {
    const { window } = parseHTML('<!doctype html><html><body><div id="root"></div></body></html>');
    const globals = { window, document: window.document, HTMLElement: window.HTMLElement, Node: window.Node, Event: window.Event, IS_REACT_ACT_ENVIRONMENT: true };
    const previous = Object.fromEntries(Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
    for (const [key, value] of Object.entries(globals)) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    let tree: { render(node: unknown): void; unmount(): void } | undefined;
    try {
      const { createElement, act } = requirePwa('react');
      const { createRoot } = requirePwa('react-dom/client');
      const { DaemonContext } = await import('../../../../apps/pwa/src/components/providers/DaemonProvider.js');
      const { MyAppChatCard } = await import('../../../../apps/pwa/src/components/chat/blocks/MyAppChatCard.js');

      // 1. Corrupt/unreadable usage ledger: page and card API must still open, and card cost line must say so.
      const brokenRoot = join(ctx.universeRoot, 'apps-unreadable');
      const brokenInstantRoot = join(brokenRoot, 'instant-apps');
      const policy = { ...instantAppsPolicy(), quickProviders: [] };
      const brokenStore = createInstantAppStore(brokenInstantRoot, policy);
      assert.equal(brokenStore.save('notes', 'Notes', '<html><body>Notes page</body></html>').ok, true);
      mkdirSync(brokenInstantRoot, { recursive: true });
      writeFileSync(join(brokenInstantRoot, 'ai-usage.sqlite'), 'not a valid sqlite database', 'utf8');

      const brokenSource = { root: brokenRoot, host: { slugs: [], getManifest: () => undefined }, lifecycles: () => [], versions: () => ({ close() {}, list() { return []; } }) };
      const pageRes = await handleInstantApps(new Request('http://localhost/v1/instant-apps/notes'), brokenStore, { policy, answer: async () => 'ok', speak: async () => null });
      assert.equal(pageRes.status, 200, 'instant app page must still open when usage ledger is unreadable');

      const listRes = await handleMyApps(new Request('http://localhost/v1/my-apps'), brokenSource as never);
      assert.equal(listRes.status, 200, 'my-apps list must still open when usage ledger is unreadable');

      const cardRes = await handleMyApps(new Request('http://localhost/v1/my-apps/page%3Anotes'), brokenSource as never);
      assert.equal(cardRes.status, 200, 'app card endpoint must still open when usage ledger is unreadable');
      const { app: brokenApp } = await cardRes.json() as { app: { title: string; state: string; instantAiUsage?: { unreadable?: boolean; calls?: number; source: string } } };
      assert.equal(brokenApp.title, 'Notes');
      assert.equal(brokenApp.state, 'live');
      assert.equal(brokenApp.instantAiUsage?.unreadable, true, 'unreadable ledger must be flagged, not omitted or zeroed');
      assert.equal(brokenApp.instantAiUsage?.calls, undefined, 'unreadable ledger must not report a numeric call count');
      assert.equal(brokenApp.instantAiUsage?.source, 'instant-app ask/translate provider attempts');

      const host = window.document.getElementById('root')!;
      const brokenClient = {
        fetchJson: async (path: string) => {
          const response = await handleMyApps(new Request(`http://localhost${path}`), brokenSource as never);
          if (!response.ok) throw new Error(`HTTP ${response.status}`);
          return response.json();
        },
      };
      const daemon = { client: brokenClient, config: { baseUrl: '', token: '', provider: '' }, setConfig() {}, sessionId: '', setSessionId() {} };
      tree = createRoot(host);
      await act(async () => { tree!.render(createElement(DaemonContext.Provider, { value: daemon }, createElement(MyAppChatCard, { id: 'page:notes' }))); });
      for (let i = 0; i < 20 && host.textContent?.includes('Loading app card'); i++) {
        await act(async () => { await new Promise(resolve => setTimeout(resolve, 10)); });
      }
      assert.match(host.textContent ?? '', /Notes/, `Expected app card title; got ${host.textContent}`);
      assert.match(host.textContent ?? '', /Usage ledger could not be read/, `Expected unreadable ledger message; got ${host.textContent}`);
      assert.doesNotMatch(host.textContent ?? '', /Could not load the app card\./);
      assert.doesNotMatch(host.textContent ?? '', /AI calls: 0\b/);

      // 2. Edge E1: readable usage ledger and unmeasured history remain unchanged.
      const healthyRoot = join(ctx.universeRoot, 'apps-healthy');
      const healthyStore = createInstantAppStore(join(healthyRoot, 'instant-apps'), policy);
      assert.equal(healthyStore.save('notes', 'Notes', '<html><body>Notes</body></html>').ok, true);
      assert.equal(healthyStore.save('empty', 'Empty', '<html><body>Empty</body></html>').ok, true);
      const deps = { policy, answer: async () => 'answer', speak: async () => null };
      for (let i = 0; i < 2; i++) {
        const askRes = await handleInstantApps(new Request('http://localhost/v1/instant-apps/notes/ask', { method: 'POST', body: JSON.stringify({ text: 'hello' }) }), healthyStore, deps);
        assert.equal(askRes.status, 200);
      }
      const healthySource = { root: healthyRoot, host: { slugs: [], getManifest: () => undefined }, lifecycles: () => [], versions: () => ({ close() {}, list() { return []; } }) };
      const healthyRes = await handleMyApps(new Request('http://localhost/v1/my-apps/page%3Anotes'), healthySource as never);
      assert.equal(healthyRes.status, 200);
      const { app: healthyApp } = await healthyRes.json() as { app: { instantAiUsage?: { calls: number; source: string; since: string } } };
      assert.equal(healthyApp.instantAiUsage?.calls, 2);
      assert.equal(healthyApp.instantAiUsage?.source, 'instant-app ask/translate provider attempts');

      const emptyRes = await handleMyApps(new Request('http://localhost/v1/my-apps/page%3Aempty'), healthySource as never);
      const { app: emptyApp } = await emptyRes.json() as { app: { instantAiUsage?: { calls?: number; unreadable?: boolean; sentBytes?: number } } };
      assert.equal(emptyApp.instantAiUsage?.unreadable, undefined, 'an app that made none is not an unreadable ledger');
      assert.equal(emptyApp.instantAiUsage?.calls, 0, 'an app that made none shows 0 calls');
      assert.equal(emptyApp.instantAiUsage?.sentBytes, 0, 'an app that sent none shows 0');

      return { ok: true };
    } catch (error) {
      return simWorldFailure(error instanceof Error ? error.message : String(error));
    } finally {
      if (tree) {
        const { act } = requirePwa('react');
        await act(async () => { tree!.unmount(); });
      }
      for (const [key, descriptor] of Object.entries(previous)) {
        if (descriptor) Object.defineProperty(globalThis, key, descriptor);
        else Reflect.deleteProperty(globalThis, key);
      }
    }
  },
}];
