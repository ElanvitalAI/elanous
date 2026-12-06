import { createRequire } from 'node:module';
import { JSDOM } from 'jsdom';
import type { SimWorldScenario } from '../types.js';

const requirePwa = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));
type ReactRuntime = {
  createElement: (type: unknown, props?: Record<string, unknown> | null, ...children: unknown[]) => unknown;
  act: (action: () => Promise<void>) => Promise<void>;
};
type DomRuntime = { createRoot: (container: Element) => { render: (node: unknown) => void; unmount: () => void } };

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PWA-ENGLISH-CHAT-MENU',
  title: 'The PWA chat list opens, presents, and dismisses a conversation menu using English accessible names',
  async run({ recorder }) {
    const { createElement, act } = requirePwa('react') as ReactRuntime;
    const { createRoot } = requirePwa('react-dom/client') as DomRuntime;
    const listModule = '../../../../apps/pwa/src/components/chat/ChatConversationList.tsx';
    const providerModule = '../../../../apps/pwa/src/components/providers/DaemonProvider.tsx';
    const serviceModule = '../../../../apps/pwa/src/lib/sessions-service.ts';
    const { ChatConversationList } = await import(listModule);
    const { DaemonContext } = await import(providerModule);
    const { getSessionsService, _resetSessionsServiceSingletonForTest } = await import(serviceModule);
    const dom = new JSDOM('<div id="root"></div>', { url: 'http://device/app/chat/' });
    const globals = { window: dom.window, document: dom.window.document, localStorage: dom.window.localStorage, IS_REACT_ACT_ENVIRONMENT: true };
    const original = Object.getOwnPropertyDescriptors(globalThis);
    for (const [key, value] of Object.entries(globals)) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });

    const session = { id: 'current', title: 'Example chat', preview: '', source: 'cli', active: true, messageCount: 1,
      createdAt: '2026-12-07T00:00:00Z', updatedAt: '2026-12-07T00:00:00Z' };
    const client = { fetchJson: async () => ({ sessions: [session] }), sessionStoreEventsUrl: () => '' };
    const daemon = { client, config: { baseUrl: '', token: '', provider: '' }, sessionId: session.id, setSessionId() {}, setConfig() {} };
    const doc = dom.window.document;
    const page = createRoot(doc.getElementById('root')!);

    try {
      await act(async () => { page.render(createElement(DaemonContext.Provider, { value: daemon }, createElement(ChatConversationList))); });
      await act(async () => { await getSessionsService(client).forceRefresh(); });

      const list = doc.querySelector('nav[aria-label="Chats"]');
      const search = list?.querySelector('input[type="search"][aria-label="Search chats"]');
      const trigger = list?.querySelector<HTMLButtonElement>('button[aria-label="Chat options"]');
      await act(async () => { trigger?.click(); });
      const menu = doc.querySelector('[role="menu"]');
      const copy = menu?.querySelector('button[aria-label="Copy chat ID"]');
      const rename = [...(menu?.querySelectorAll<HTMLButtonElement>('button[role="menuitem"]') ?? [])]
        .find((button) => button.textContent?.trim() === 'Rename');
      await act(async () => { rename?.click(); });
      const name = doc.querySelector('input[aria-label="Chat name"]');
      await act(async () => { doc.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });

      const observed = {
        list: Boolean(list), search: Boolean(search), trigger: Boolean(trigger), copy: Boolean(copy),
        name: Boolean(name), closed: !doc.querySelector('[role="menu"]') && trigger?.getAttribute('aria-expanded') === 'false',
      };
      recorder.event('pwa.chat-menu.done-when', observed);
      return Object.values(observed).every(Boolean) ? { ok: true } : { ok: false, diff: JSON.stringify(observed) };
    } finally {
      await act(async () => { page.unmount(); });
      _resetSessionsServiceSingletonForTest();
      dom.window.close();
      for (const key of Object.keys(globals)) {
        if (original[key]) Object.defineProperty(globalThis, key, original[key]);
        else Reflect.deleteProperty(globalThis, key);
      }
    }
  },
}];
