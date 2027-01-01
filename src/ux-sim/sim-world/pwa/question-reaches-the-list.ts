// QUESTION-REACHES-THE-LIST — a person sends something, goes back to the list and waits: the question of that chat must not run out under the list.
import { createRequire } from 'node:module';
import { JSDOM } from 'jsdom';
import type { SimWorldScenario } from '../types.js';

const requirePwa = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));
const TRIP = 'sim-trip';
const OTHER = 'sim-other';
const COMMAND = 'mkdir -p trip';
const sessions = [
  { id: TRIP, title: 'Trip to Busan' },
  { id: OTHER, title: 'Shopping list' },
].map(session => ({
  ...session, source: 'cli', active: true, preview: session.title, messageCount: 1,
  createdAt: '2026-12-07T00:00:00Z', updatedAt: '2026-12-07T00:00:00Z',
}));

interface ReactRuntime {
  createElement(type: unknown, props?: Record<string, unknown> | null, ...children: unknown[]): unknown;
  useState(initial: string): [string, (value: string) => void];
  act(action: () => Promise<void>): Promise<void>;
}

interface DomRuntime {
  createRoot(container: Element): { render(node: unknown): void; unmount(): void };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'QUESTION-REACHES-THE-LIST',
  title: 'A question that comes while the list lies over the chat is seen and answered on the list',
  async run({ recorder }) {
    const dom = new JSDOM('<div id="root"></div>', {
      url: 'https://pwa.test/app/chat/', pretendToBeVisual: true,
    });
    const win = dom.window;
    const doc = win.document;
    Object.defineProperty(win, 'innerWidth', { value: 390 });
    Object.defineProperty(win, 'innerHeight', { value: 844 });
    Object.defineProperty(win, 'matchMedia', { value: (query: string) => Object.assign(new win.EventTarget(), { matches: query === '(max-width: 640px)', media: query }) });
    win.HTMLElement.prototype.scrollTo = function (options?: ScrollToOptions | number, y?: number) {
      const top = typeof options === 'number' ? y : options?.top;
      this.scrollTop = top ?? this.scrollTop;
    };

    const globals = {
      window: win, document: doc, localStorage: win.localStorage,
      Element: win.Element, HTMLElement: win.HTMLElement, IS_REACT_ACT_ENVIRONMENT: true,
      // All daemon traffic in the scene goes through the synthetic client.
      fetch: async () => new Response(null, { status: 503 }),
    };
    const originals = Object.getOwnPropertyDescriptors(globalThis);
    for (const [name, value] of Object.entries(globals)) {
      Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
    }

    // The chat server's side of the connection: what it asks, and what it is answered.
    let ask: ((params: unknown) => Promise<unknown>) | undefined;
    const client = {
      fetchJson: async (path: string) => {
        if (path === '/v1/sessions/store') return { sessions };
        if (path === `/v1/sessions/store/${TRIP}?ifExists=1`) return { messages: [{ role: 'user', content: 'Make a folder for the trip' }] };
        return {};
      },
      fetchResponse: async (path: string) => Response.json(path === '/v1/decisions?status=open' ? { decisions: [] } : { items: [] }),
      connectAcp: ({ sessionId }: { sessionId: string }) => {
        return {
          ready: Promise.resolve(sessionId),
          on: () => () => {},
          onAny: () => () => {},
          onRequest(method: string, handler: (params: unknown) => Promise<unknown>) {
            if (method === 'session/request_permission') ask = handler;
            return () => { if (ask === handler) ask = undefined; };
          },
          close() {},
          send: async () => ({ stopReason: 'end_turn' }),
        };
      },
      sessionStoreEventsUrl: () => '',
      subscribeChatEvents: () => () => {},
      subscribeChatFeedbackEvents: () => () => {},
      voiceWsUrl: () => '',
    };

    let unmount: (() => Promise<void>) | undefined;
    let resetSessions: (() => void) | undefined;
    try {
      const { createElement, act, useState } = requirePwa('react') as ReactRuntime;
      const { createRoot } = requirePwa('react-dom/client') as DomRuntime;
      const panelModule = '../../../../apps/pwa/src/components/chat/ChatPanel.tsx';
      const providerModule = '../../../../apps/pwa/src/components/providers/DaemonProvider.tsx';
      const serviceModule = '../../../../apps/pwa/src/lib/sessions-service.ts';
      const { ChatPanel } = await import(panelModule);
      const { DaemonContext } = await import(providerModule);
      const { getSessionsService, _resetSessionsServiceSingletonForTest } = await import(serviceModule);
      const page = createRoot(doc.getElementById('root')!);
      unmount = () => act(async () => { page.unmount(); });
      resetSessions = _resetSessionsServiceSingletonForTest;
      function Host() {
        const [sessionId, setSessionId] = useState(TRIP);
        return createElement(DaemonContext.Provider, { value: {
          client, config: { baseUrl: win.location.origin, token: '', provider: '' },
          sessionId, setSessionId, setConfig() {},
        } }, createElement(ChatPanel, { mobileSimple: true, showConversationList: true }));
      }

      const click = (button?: HTMLButtonElement | null) => act(async () => { button?.click(); });
      await act(async () => { page.render(createElement(Host)); });
      await act(async () => { await getSessionsService(client).forceRefresh(); });

      const one = (selector: string) => doc.querySelector(selector);
      const question = (id: string) => ({ sessionId: TRIP, toolCall: { toolCallId: id, title: 'Bash', rawInput: { command: COMMAND } }, _meta: { elanousApprovalTimeoutMs: 60_000 },
        options: [{ optionId: `${id}-yes`, kind: 'allow_once' }, { optionId: `${id}-always`, kind: 'allow_always' }, { optionId: `${id}-no`, kind: 'reject_once' }] });
      const LIST = '#chat-conversation-drawer';
      const press = (name: string) => click([...doc.querySelectorAll<HTMLButtonElement>(`${LIST} [data-el="tool-approval.card"] button`)].find(button => button.textContent === name));
      const row = () => [...doc.querySelectorAll(`${LIST} li`)].find(li => li.textContent?.includes('Trip to Busan'))?.textContent ?? '';
      const failures: string[] = [];
      const check = (name: string, passed: boolean) => { if (!passed) failures.push(name); };

      await click(doc.querySelector<HTMLButtonElement>('[data-elanous-list-door]'));
      check('the list is open and quiet', !!one(LIST) && !one(`${LIST} [data-el="tool-approval.card"]`) && !row().includes('Needs your answer'));
      let answered: Promise<unknown> = Promise.resolve();
      await act(async () => { answered = ask!(question('first')); });
      const foot = one(`${LIST} [data-elanous-list-question]`);
      check('the card stands on the list', !!foot?.querySelector('[data-el="tool-approval.card"]') && !foot.closest('[inert]'));
      check('it says which chat asks', !!foot?.textContent?.includes('Trip to Busan'));
      check('the row of the chat says it waits', row().includes('Needs your answer'));
      check('the other row does not', !([...doc.querySelectorAll(`${LIST} li`)].find(li => li.textContent?.includes('Shopping list'))?.textContent ?? 'Needs your answer').includes('Needs your answer'));
      await press('Do it');
      check('yes reaches the server', JSON.stringify(await answered) === JSON.stringify({ outcome: { outcome: 'selected', optionId: 'first-yes' } }));
      check('the list stays and is quiet again', !!one(LIST) && !one(`${LIST} [data-elanous-list-question]`) && !row().includes('Needs your answer'));

      await act(async () => { answered = ask!(question('second')); });
      await press("Don't do it");
      check('no reaches the server', JSON.stringify(await answered) === JSON.stringify({ outcome: { outcome: 'selected', optionId: 'second-no' } }));

      // A question that waits already goes along to the list, and back into the chat.
      await click([...doc.querySelectorAll<HTMLButtonElement>(`${LIST} li button`)].find(button => button.textContent?.includes('Trip to Busan')));
      await act(async () => { answered = ask!(question('third')); });
      check('in the chat it stands in the chat', !one(LIST) && !!one('[data-el="tool-approval.card"]'));
      await click(doc.querySelector<HTMLButtonElement>('[data-elanous-list-door]'));
      await press('Do it');
      check('answered on the list, gone in the chat', JSON.stringify(await answered).includes('third-yes') && !one('[data-el="tool-approval.card"]'));
      recorder.event('pwa.question-reaches-the-list', { asked: 3, failed: failures.length });
      return failures.length ? { ok: false, diff: `Not seen: ${failures.join(', ')}` } : { ok: true };
    } finally {
      await unmount?.();
      resetSessions?.();
      win.close();
      for (const name of Object.keys(globals)) {
        if (originals[name]) Object.defineProperty(globalThis, name, originals[name]);
        else Reflect.deleteProperty(globalThis, name);
      }
    }
  },
}];
