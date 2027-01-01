import { createRequire } from 'node:module';
import { JSDOM } from 'jsdom';
import type { SimWorldScenario } from '../types.js';

const requirePwa = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));
const FIRST = 'sim-design';
const SECOND = 'sim-release';
const INSTRUCTION = 'Review the release notes.';
const REPLY = 'The release notes are ready.';
const REVIEW_GRAPH = 'sim-release-graph';
const REVIEW_RUN = 'sim-review-run';
const REVIEW_NODE = 'sim-publish-node';
const APPROVAL_PATH = `/v1/graph-approvals/${REVIEW_GRAPH}/${REVIEW_RUN}`;
const sessions = [
  { id: FIRST, title: 'Design review' },
  { id: SECOND, title: 'Release review' },
].map(session => ({
  ...session, source: 'cli', active: true, preview: session.title, messageCount: 1,
  createdAt: '2026-12-07T00:00:00Z', updatedAt: '2026-12-07T00:00:00Z',
}));

interface MobileChatReceipt {
  initialChat: boolean;
  switchedChat: boolean;
  image: boolean;
  screenshot: boolean;
  prompt: boolean;
  reply: boolean;
  approval: boolean;
}

interface ReactRuntime {
  createElement(type: unknown, props?: Record<string, unknown> | null, ...children: unknown[]): unknown;
  useState(initial: string): [string, (value: string) => void];
  act(action: () => Promise<void>): Promise<void>;
}

interface DomRuntime {
  createRoot(container: Element): { render(node: unknown): void; unmount(): void };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'MOBILE-CHAT-REVIEW-PWA',
  title: 'Review and act on a Nexus chat at phone width',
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

    const prompts: unknown[] = [];
    const approvals: unknown[] = [];
    const client = {
      fetchJson: async (path: string) => {
        if (path === '/v1/sessions/store') return { sessions };
        if (path === `/v1/sessions/store/${FIRST}?ifExists=1`) return { messages: [{ role: 'assistant', content: 'Design notes are ready.' }] };
        if (path === `/v1/sessions/store/${SECOND}?ifExists=1`) return {
          messages: [
            { role: 'tool', content: 'Generated image', toolName: 'generate_image',
              toolResult: JSON.stringify({ content: [{ uri: new URL('/design.png', win.location.origin).href, description: 'Release artwork' }] }) },
            { role: 'tool', content: 'Captured browser', toolName: 'desktop_browser_screenshot',
              toolResult: JSON.stringify({ content: [{ uri: new URL('/capture.png', win.location.origin).href, description: 'Release screenshot' }] }) },
            { role: 'assistant', content: 'Release preview is ready.' },
          ],
        };
        return {};
      },
      fetchResponse: async (path: string, init?: RequestInit) => {
        if (path === APPROVAL_PATH && init?.method === 'POST') {
          approvals.push({ path, body: JSON.parse(String(init.body)) });
          return Response.json({ decision: 'approved' });
        }
        if (path === '/v1/graph-approvals') return Response.json({ items: approvals.length ? [] : [
          { graphId: REVIEW_GRAPH, runId: REVIEW_RUN, nodeId: REVIEW_NODE, message: 'Publish release notes?', since: '', path: [], recent: [] },
        ] });
        if (path === '/v1/decisions?status=open') return Response.json({ decisions: [] });
        return Response.json({}, { status: 404 });
      },
      connectAcp: ({ sessionId }: { sessionId: string }) => {
        const updates = new Set<(frame: unknown) => void>();
        return {
          ready: Promise.resolve(sessionId),
          on(kind: string, listener: (frame: unknown) => void) {
            if (kind === 'sessionUpdate') updates.add(listener);
            return () => updates.delete(listener);
          },
          onAny: () => () => {},
          onRequest: () => () => {},
          close: () => updates.clear(),
          async send(method: string, body: unknown) {
            if (method !== 'session/prompt') return {};
            prompts.push(body);
            for (const update of updates) update({
              params: { sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: REPLY } } },
            });
            return { stopReason: 'end_turn' };
          },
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
        const [sessionId, setSessionId] = useState(FIRST);
        return createElement(DaemonContext.Provider, { value: {
          client, config: { baseUrl: win.location.origin, token: '', provider: '' },
          sessionId, setSessionId, setConfig() {},
        } }, createElement(ChatPanel, { mobileSimple: true, showConversationList: true }));
      }

      const click = (button?: HTMLButtonElement | null) => act(async () => { button?.click(); });
      const text = (value: string) => doc.body.textContent?.includes(value) ?? false;
      await act(async () => { page.render(createElement(Host)); });
      await act(async () => { await getSessionsService(client).forceRefresh(); });

      const initialChat = text('Design notes are ready.');
      await click(doc.querySelector<HTMLButtonElement>('button[aria-controls="chat-conversation-drawer"]'));
      const drawer = doc.querySelector('#chat-conversation-drawer');
      const conversation = [...(drawer?.querySelectorAll('button') ?? [])]
        .find(button => button.textContent?.includes('Release review'));
      await click(conversation);
      const switchedChat = text('Release preview is ready.') && !text('Design notes are ready.')
        && !doc.querySelector('#chat-conversation-drawer');
      const image = Boolean(doc.querySelector('[data-elanous-image-gallery] img[alt="Release artwork"]'));
      await click(doc.querySelector<HTMLButtonElement>('button[aria-label="Open Release screenshot"]'));
      const screenshot = Boolean(doc.querySelector('[data-elanous-image-viewer] img[alt="Release screenshot"]'));
      await click([...doc.querySelectorAll<HTMLButtonElement>('[data-elanous-image-viewer] button')].find(button => button.textContent === 'Close'));

      const input = doc.querySelector('textarea');
      if (input) await act(async () => {
        Object.getOwnPropertyDescriptor(win.HTMLTextAreaElement.prototype, 'value')?.set?.call(input, INSTRUCTION);
        input.dispatchEvent(new win.Event('input', { bubbles: true }));
      });
      await click(doc.querySelector<HTMLButtonElement>('button[aria-label="Send"]'));
      await click(doc.querySelector<HTMLButtonElement>('button[aria-controls="chat-mobile-actions"]'));
      const approvalButton = [...doc.querySelectorAll<HTMLButtonElement>('#chat-approvals-panel button')]
        .find(button => button.textContent?.trim() === '승인');
      await click(approvalButton);

      const sentPrompt = prompts[0] as {
        sessionId?: unknown;
        prompt?: unknown;
        _meta?: { elanous?: { chatWidgets?: unknown; messageId?: unknown } };
      } | undefined;
      const receipt: MobileChatReceipt = {
        initialChat, switchedChat, image, screenshot,
        prompt: prompts.length === 1
          && sentPrompt?.sessionId === SECOND
          && JSON.stringify(sentPrompt?.prompt) === JSON.stringify([{ type: 'text', text: INSTRUCTION }])
          && sentPrompt?._meta?.elanous?.chatWidgets === true
          && typeof sentPrompt?._meta?.elanous?.messageId === 'string'
          && sentPrompt._meta.elanous.messageId.length > 0,
        reply: text(REPLY),
        approval: JSON.stringify(approvals) === JSON.stringify([{ path: APPROVAL_PATH, body: { decision: 'approved' } }])
          && !doc.querySelector('button[aria-controls="chat-mobile-actions"]'),
      };
      recorder.event('pwa.mobile-chat-review.done-when', { ...receipt });
      const failures = Object.entries(receipt).filter(([, passed]) => !passed).map(([name]) => name);
      return failures.length ? { ok: false, diff: `Missing mobile chat evidence: ${failures.join(', ')}` } : { ok: true };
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
