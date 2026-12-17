import { createRequire } from 'node:module';
import { JSDOM } from 'jsdom';
import type { SimWorldScenario } from '../types.js';

const chatDir = new URL('../../../../apps/pwa/src/components/chat/', import.meta.url);
const requirePwa = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));
type ReactRuntime = {
  createElement: (type: unknown, props?: Record<string, unknown> | null, ...children: unknown[]) => unknown;
  act: (action: () => Promise<void>) => Promise<void>;
};
type DomRuntime = { createRoot: (container: Element) => { render: (node: unknown) => void; unmount: () => void } };

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HOT-FILE-SPLIT-CHATCONVERSATIONLIST-A915FB',
  title: 'The chat sidebar delegates terminal controls and still renders a preview-only row with its first line and relative time',
  async run(ctx) {
    const list = new URL('ChatConversationList.tsx', chatDir);
    const terminals = Bun.file(new URL('useConversationTerminals.ts', chatDir));
    const labels = new URL('conversation-list-labels.ts', chatDir);
    const source = await Bun.file(list).text();
    if (!source.includes("from './useConversationTerminals'") ||
        !source.includes("from './conversation-list-labels'") ||
        !await terminals.exists() || !await Bun.file(labels).exists()) {
      return { ok: false, diff: 'The sidebar does not delegate terminal controls and display formatting to separate modules' };
    }

    // r2 (review core): render the real list — a title-less session and a fixed clock — and read the row it draws.
    const { createElement, act } = requirePwa('react') as ReactRuntime;
    const { createRoot } = requirePwa('react-dom/client') as DomRuntime;
    const { ChatConversationList } = await import(list.href);
    // runtime-only paths (as in english-chat-menu.ts): the PWA modules load under Bun, outside the root tsconfig
    const providerModule = '../../../../apps/pwa/src/components/providers/DaemonProvider.tsx';
    const serviceModule = '../../../../apps/pwa/src/lib/sessions-service.ts';
    const { DaemonContext } = await import(providerModule);
    const { getSessionsService, _resetSessionsServiceSingletonForTest } = await import(serviceModule);
    const now = Date.parse('2026-12-14T00:05:00Z');
    const dom = new JSDOM('<div id="root"></div>', { url: 'http://device/app/chat/' });
    const globals = { window: dom.window, document: dom.window.document, localStorage: dom.window.localStorage, IS_REACT_ACT_ENVIRONMENT: true };
    const original = Object.getOwnPropertyDescriptors(globalThis);
    const realNow = Date.now;
    for (const [key, value] of Object.entries(globals)) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    Date.now = () => now;

    const session = { id: 'preview-only', title: '', preview: '# First line\nSecond line', source: 'cli', active: true, messageCount: 1,
      createdAt: '2026-12-14T00:00:00Z', updatedAt: '2026-12-14T00:00:00Z' };
    const client = { fetchJson: async () => ({ sessions: [session] }), sessionStoreEventsUrl: () => '' };
    const daemon = { client, config: { baseUrl: '', token: '', provider: '' }, sessionId: session.id, setSessionId() {}, setConfig() {} };
    const doc = dom.window.document;
    const page = createRoot(doc.getElementById('root')!);
    try {
      await act(async () => { page.render(createElement(DaemonContext.Provider, { value: daemon }, createElement(ChatConversationList))); });
      await act(async () => { await getSessionsService(client).forceRefresh(); });
      const row = doc.querySelector('nav[aria-label="Chats"] button[aria-current="page"]');
      const spans = [...(row?.querySelectorAll(':scope > span') ?? [])].map((span) => span.textContent?.trim() ?? '');
      const title = spans[0] ?? '';
      const time = spans[spans.length - 1] ?? '';
      ctx.recorder.event('pwa.chat-conversation-list.preview-row', { title, time });
      return title === 'First line' && time.startsWith('5m ago') && !(row?.textContent ?? '').includes('Second line')
        ? { ok: true }
        : { ok: false, diff: `Unexpected rendered row: ${JSON.stringify(spans)}` };
    } finally {
      await act(async () => { page.unmount(); });
      _resetSessionsServiceSingletonForTest();
      Date.now = realNow;
      dom.window.close();
      for (const key of Object.keys(globals)) {
        if (original[key]) Object.defineProperty(globalThis, key, original[key]);
        else Reflect.deleteProperty(globalThis, key);
      }
    }
  },
}];
