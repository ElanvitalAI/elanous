import { strict as assert } from 'node:assert';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { JSDOM } from 'jsdom';
import { NoticeDoor, _setNoticeDoorForTest } from '../../../notices/notice-door.js';
import { NoticeLedger } from '../../../notices/notice-ledger.js';
import { handleNotices } from '../../../notices/notices-api.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const requirePwa = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));

async function flushUi(ticks = 6): Promise<void> {
  const { act } = requirePwa('react') as { act: (fn: () => Promise<void>) => Promise<void> };
  for (let i = 0; i < ticks; i++) {
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 10)); });
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'ELAN-ASK-RUN-46EBDB75-FEEA-4CE0-B649-7BCE9644B85A-REST-OPEN',
    title: 'Shipped mobile ChatLayout while-I-was-away card and computer-view boundary',
    async run(ctx) {
      const dom = new JSDOM('<div id="root"></div>', { url: 'https://pwa.test/app/chat/', pretendToBeVisual: true });
      const win = dom.window;
      const doc = win.document;
      Object.defineProperty(win, 'innerWidth', { value: 390, configurable: true });
      Object.defineProperty(win, 'innerHeight', { value: 844, configurable: true });
      Object.defineProperty(win, 'matchMedia', {
        value: (query: string) => Object.assign(new win.EventTarget(), { matches: query === '(max-width: 640px)', media: query }),
        configurable: true,
      });
      win.HTMLElement.prototype.scrollTo = function (options?: ScrollToOptions | number, y?: number) {
        const top = typeof options === 'number' ? y : options?.top;
        this.scrollTop = top ?? this.scrollTop;
      };

      const ledger = new NoticeLedger(join(ctx.universeRoot, `away-mobile-${ctx.seed}-${ctx.engine}.db`));
      let now = 1_000_000;
      const door = new NoticeDoor(ledger, { now: () => now, subscriptions: () => [] });
      _setNoticeDoorForTest(door);
      const auth = { bearerToken: 'test-owner' };
      const headers = { authorization: 'Bearer test-owner' };

      const globals: Record<string, unknown> = {
        window: win,
        document: doc,
        localStorage: win.localStorage,
        sessionStorage: win.sessionStorage,
        navigator: win.navigator,
        Element: win.Element,
        HTMLElement: win.HTMLElement,
        IS_REACT_ACT_ENVIRONMENT: true,
        fetch: async (input: string | URL | Request, init?: RequestInit) => {
          const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
          if (new URL(url).pathname.startsWith('/v1/notices')) {
            return handleNotices(new Request(url, init), auth);
          }
          return new Response(JSON.stringify({}), { status: 404 });
        },
      };
      const originals = Object.fromEntries(Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
      for (const [key, value] of Object.entries(globals)) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });

      let root: { render(node: unknown): void; unmount(): void } | undefined;
      try {
        const { createElement, act } = requirePwa('react') as {
          createElement: (type: unknown, props?: Record<string, unknown> | null, ...children: unknown[]) => unknown;
          act: (fn: () => Promise<void>) => Promise<void>;
        };
        const { createRoot } = requirePwa('react-dom/client') as {
          createRoot: (container: Element) => { render(node: unknown): void; unmount(): void };
        };
        const { DaemonContext } = await import('../../../../apps/pwa/src/components/providers/DaemonProvider.js');
        const { ChatLayout } = await import('../../../../apps/pwa/src/components/chat/ChatLayout.js');

        // E1: unauthenticated /v1/notices/away remains 401
        assert.equal((await handleNotices(new Request('https://example.test/v1/notices/away'), auth)).status, 401);

        // Before initial computer view
        door.happened({ key: 'before-job', kind: 'task_done', name: 'Before look', place: 'chat:s1', url: '/app/chat' });
        now += 1000;

        // Initial computer view sets shared boundary
        const beat1 = await handleNotices(new Request('https://example.test/v1/notices/here', {
          method: 'POST',
          headers,
          body: JSON.stringify({ page: 'desktop', device: 'desktop', kind: 'computer', front: true, idleMs: 0, places: [], can: true }),
        }), auth);
        assert.equal(beat1.status, 200);

        now += 1000;
        door.happened({ key: 'done-1', kind: 'task_done', name: 'Build release', place: 'chat:s1', url: '/app/chat' });
        door.happened({ key: 'fail-1', kind: 'task_failed', name: 'Deploy staging', place: 'chat:s1', url: '/app/chat' });
        door.happened({ key: 'wait-1', kind: 'decision', name: 'Approve release', place: 'chat:s1', url: '/app/chat' });
        door.happened({ key: 'acked-1', kind: 'task_done', name: 'Opened on desktop', place: 'chat:s1', url: '/app/chat' });

        // Acknowledge one item on desktop before mobile opens
        const ackRes = await handleNotices(new Request('https://example.test/v1/notices/open', {
          method: 'POST',
          headers,
          body: JSON.stringify({ key: 'acked-1' }),
        }), auth);
        assert.equal(ackRes.status, 200);

        const client = {
          connectAcp: () => { throw new Error('no ACP'); },
          voiceWsUrl: () => '',
          voiceCost: async () => ({}),
          fetchJson: async () => ({ messages: [] }),
          fetchResponse: async () => new Response(JSON.stringify({ items: [], decisions: [] }), { status: 200 }),
          subscribeChatEvents: () => () => {},
          subscribeChatFeedbackEvents: () => () => {},
          promptStream: async () => ({ sessionId: 'session-1', text: '', stopReason: 'end_turn' }),
          listSessions: async () => [],
        };
        const daemon = {
          client,
          config: { baseUrl: 'https://example.test', token: 'test-owner', provider: '' },
          setConfig: () => {},
          sessionId: 'session-1',
          setSessionId: () => {},
          daemonAvailable: true,
        };

        const host = doc.getElementById('root')!;
        root = createRoot(host);
        await act(async () => {
          root!.render(createElement(DaemonContext.Provider, { value: daemon as never }, createElement(ChatLayout, { mobileSimple: true })));
        });
        await flushUi();

        // C1 & U1: One card on shipped mobile ChatLayout lists completed, failed, waiting once; excludes before-look & acknowledged
        const cardsBefore = doc.querySelectorAll('section[aria-label="While I was away"]');
        assert.equal(cardsBefore.length, 1, 'Expected one While I was away card on mobile ChatLayout');
        const itemsBefore = [...cardsBefore[0]!.querySelectorAll('li')].map(el => el.textContent ?? '');
        assert.deepEqual(itemsBefore.sort(), ['Approve release', 'Build release', 'Deploy staging']);
        for (const label of ['Build release', 'Deploy staging', 'Approve release']) {
          assert.equal(itemsBefore.filter(text => text === label).length, 1, `Expected ${label} once`);
        }
        assert.equal(itemsBefore.includes('Before look'), false);
        assert.equal(itemsBefore.includes('Opened on desktop'), false);

        // C2: User looks at the computer in between; mobile refreshes and shows only what came after
        now += 1000;
        const beat2 = await handleNotices(new Request('https://example.test/v1/notices/here', {
          method: 'POST',
          headers,
          body: JSON.stringify({ page: 'desktop', device: 'desktop', kind: 'computer', front: true, idleMs: 0, places: [], can: true }),
        }), auth);
        assert.equal(beat2.status, 200);

        now += 1000;
        door.happened({ key: 'done-2', kind: 'task_done', name: 'Post-view build', place: 'chat:s1', url: '/app/chat' });
        door.happened({ key: 'wait-2', kind: 'task_waiting', name: 'Post-view approval', place: 'chat:s1', url: '/app/chat' });

        await act(async () => { win.dispatchEvent(new win.Event('focus')); });
        await flushUi();

        const cardsAfter = doc.querySelectorAll('section[aria-label="While I was away"]');
        assert.equal(cardsAfter.length, 1, 'Expected one While I was away card after computer view');
        const itemsAfter = [...cardsAfter[0]!.querySelectorAll('li')].map(el => el.textContent ?? '');
        assert.deepEqual(itemsAfter.sort(), ['Post-view approval', 'Post-view build']);
        assert.equal(itemsAfter.includes('Build release'), false);
        assert.equal(itemsAfter.includes('Deploy staging'), false);
        assert.equal(itemsAfter.includes('Approve release'), false);

        ctx.recorder.event('simkit.metric', { tasks: 2, completed: 2, hints: 0, calls: 2, timeMs: 10 });
        return { ok: true };
      } catch (error) {
        return simWorldFailure(`Mobile While I Was Away failed: ${String(error)}`);
      } finally {
        if (root) {
          const { act } = requirePwa('react') as { act: (fn: () => Promise<void>) => Promise<void> };
          await act(async () => { root!.unmount(); });
        }
        _setNoticeDoorForTest(undefined);
        ledger.close();
        dom.window.close();
        for (const [key, descriptor] of Object.entries(originals)) {
          if (descriptor) Object.defineProperty(globalThis, key, descriptor);
          else delete (globalThis as Record<string, unknown>)[key];
        }
      }
    },
  },
];
