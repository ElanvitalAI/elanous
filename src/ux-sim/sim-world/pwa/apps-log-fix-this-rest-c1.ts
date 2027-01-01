// Partial: the app card in a chat passes a selected error to the draft callback, without sending.
import { strict as assert } from 'node:assert';
import { createRequire } from 'node:module';
import { parseHTML } from 'linkedom';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
const requirePwa = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'APPS-LOG-FIX-THIS-REST-C1', title: 'An app error is offered as a draft',
  async run(ctx) {
    const { window } = parseHTML('<html><body><div id="root"></div></body></html>');
    const globals = { window, document: window.document, HTMLElement: window.HTMLElement, Node: window.Node, Event: window.Event, IS_REACT_ACT_ENVIRONMENT: true };
    const previous = Object.fromEntries(Object.keys(globals).map(k => [k, Object.getOwnPropertyDescriptor(globalThis, k)]));
    for (const [k, v] of Object.entries(globals)) Object.defineProperty(globalThis, k, { configurable: true, writable: true, value: v });
    let root: { render(v: unknown): void; unmount(): void } | undefined;
    try {
      const { createElement, act } = requirePwa('react');
      const { createRoot } = requirePwa('react-dom/client');
      const { InstantAppCard } = await import('../../../../apps/pwa/src/components/chat/blocks/InstantAppCard.js');
      const { DraftInChat, SayInChat } = await import('../../../../apps/pwa/src/components/chat/blocks/ChatChoices.js');
      const { DaemonContext } = await import('../../../../apps/pwa/src/components/providers/DaemonProvider.js');
      const app = { slug: 'notes', title: 'Notes', current: 2, versions: [{ n: 1, at: '' }, { n: 2, at: '' }] };
      const client = { fetchJson: async (_path: string, init?: RequestInit) => init?.method === 'POST' ? { app, added: false, version: 1 } : { app, page: '<html></html>' } };
      const daemon = { client, config: { baseUrl: '', token: '', provider: '' }, setConfig() {}, sessionId: '', setSessionId() {} };
      const drafts: string[] = [], sent: string[] = [];
      const host = window.document.getElementById('root')!;
      root = createRoot(host);
      await act(async () => { (root as { render(v: unknown): void }).render(createElement(DaemonContext.Provider, { value: daemon }, createElement(SayInChat.Provider, { value: (s: string) => sent.push(s) }, createElement(DraftInChat.Provider, { value: (s: string) => drafts.push(s) }, createElement(InstantAppCard, { block: { slug: 'notes', title: 'Notes', html: '' }, code: null }))))); });
      const open = host.querySelector<HTMLButtonElement>('[data-elanous-instant-app-open]');
      assert.ok(open && !open.disabled);
      await act(async () => { open.click(); });
      const frame = window.document.querySelector('iframe');
      assert.ok(frame);
      const source = {};
      Object.defineProperty(frame, 'contentWindow', { value: source });
      for (const line of ['first error', 'second error']) {
        const event = new window.Event('message');
        Object.defineProperties(event, { source: { value: source }, data: { value: { elanous: 'app-error', line } } });
        await act(async () => { window.dispatchEvent(event); });
      }
      const lines = window.document.querySelectorAll<HTMLButtonElement>('[data-elanous-app-error]');
      assert.equal(lines.length, 2);
      await act(async () => { lines[1]!.click(); });
      assert.deepEqual(drafts, ['Please help fix Notes (version 1).\n\nfirst error\nsecond error']);
      assert.deepEqual(sent, []);
      assert.equal(window.document.querySelector('iframe'), null);
      ctx.recorder.event('partial-app-error-draft', { selected: 2, sent: false });
      return { ok: true };
    } catch (error) { return simWorldFailure(`app error draft: ${String(error)}`); }
    finally {
      if (root) { const { act } = requirePwa('react'); await act(async () => root!.unmount()); }
      for (const [k, d] of Object.entries(previous)) { if (d) Object.defineProperty(globalThis, k, d); else delete (globalThis as Record<string, unknown>)[k]; }
    }
  },
}];
