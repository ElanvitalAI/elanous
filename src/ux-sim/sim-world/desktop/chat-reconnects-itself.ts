// CHAT-RECONNECTS-ITSELF — The chat page opens its lost connection again and shows what it missed, once.
// Drives the real ChatLayout, DaemonClient, ToolApprovalSheet, ChatHistory, ChatMessageView, and runAcpServer
// over loopback HTTP + WebSocket; only the nexus-restart event and model turns are synthetic.
import { strict as assert } from 'node:assert';
import { createRequire } from 'node:module';
import { runAcpServer, type AcpTurnContext } from '../../../acp/server.js';
import { acpApprovalGatedDispatch } from '../../../acp/core-turn-bridge.js';
import { clear as clearHalfAnswer } from '../../../acp/half-answer.js';
import type { AcpConnectionHandler } from '../../../acp/transport/index.js';
import { createSession } from '../../../session/index.js';
import { DaemonClient } from '../../../../apps/pwa/src/lib/daemon-client.js';
import { setDebugEnabled, _resetDebugForwarderForTest } from '../../../../apps/pwa/src/lib/debug.js';
import type { SimWorldScenario } from '../types.js';

const requirePwa = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));
const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'CHAT-RECONNECTS-ITSELF',
    title: 'The chat page opens its lost connection again and shows what it missed, once',
    async run(ctx) {
      setDebugEnabled(false);
      const { ChatLayout } = await import('../../../../apps/pwa/src/components/chat/ChatLayout.js');
      const { ChatHistory } = await import('../../../../apps/pwa/src/components/chat/ChatHistory.js');
      const { ChatInput } = await import('../../../../apps/pwa/src/components/chat/ChatInput.js');
      const { ToolApprovalSheet } = await import('../../../../apps/pwa/src/components/tool-approval/ToolApprovalSheet.js');
      const { DaemonContext } = await import('../../../../apps/pwa/src/components/providers/DaemonProvider.js');
      const { createElement } = requirePwa('react');
      const { act, create } = requirePwa('react-test-renderer');

      const until = async (condition: () => boolean, message: string, timeoutMs = 4500) => {
        const end = Date.now() + timeoutMs;
        while (!condition()) {
          if (Date.now() > end) throw new Error(message);
          await act(async () => { await wait(20); });
        }
      };

      const makeStorage = () => {
        const values = new Map<string, string>();
        return {
          getItem: (key: string) => values.get(key) ?? null,
          setItem: (key: string, value: string) => { values.set(key, value); },
          removeItem: (key: string) => { values.delete(key); },
          clear: () => { values.clear(); },
          key: (index: number) => [...values.keys()][index] ?? null,
          get length() { return values.size; },
        };
      };

      const sessionId = createSession().id;
      const store = new Map<string, Array<{ role: string; content: string }>>([
        [sessionId, [{ role: 'user', content: 'Q0' }]],
      ]);

      let currentHandler: AcpConnectionHandler | null = null;
      let acpConnects = 0;
      const activeSockets = new Set<{ close(): void }>();
      const servers: Array<{ abort: AbortController; done: Promise<void> }> = [];
      const releases: Array<() => void> = [];

      type Peer = { feed: WritableStreamDefaultWriter<Uint8Array> };
      const socket = Bun.serve<Peer | undefined>({
        port: 0,
        hostname: '127.0.0.1',
        fetch(req, srv) {
          const url = new URL(req.url);
          if (url.pathname === '/v1/acp') {
            if (!currentHandler) return new Response('restarting', { status: 503 });
            return srv.upgrade(req, { data: undefined }) ? undefined : new Response('upgrade failed', { status: 400 });
          }
          if (url.pathname.startsWith('/v1/sessions/store/')) {
            const id = decodeURIComponent(url.pathname.slice('/v1/sessions/store/'.length));
            return Response.json({ messages: store.get(id) ?? [] });
          }
          if (url.pathname === '/v1/projects') return Response.json({ projects: [] });
          if (url.pathname.startsWith('/v1/organs')) return Response.json({ organs: [], version: 1 });
          if (url.pathname.includes('/events')) {
            return new Response('', { status: 200, headers: { 'content-type': 'text/event-stream' } });
          }
          return Response.json({ items: [], decisions: [], messages: [], projects: [], organs: [] });
        },
        websocket: {
          open(ws) {
            if (!currentHandler) { ws.close(); return; }
            acpConnects += 1;
            activeSockets.add(ws);
            const inbound = new TransformStream<Uint8Array, Uint8Array>();
            ws.data = { feed: inbound.writable.getWriter() };
            void currentHandler({
              readable: inbound.readable,
              writable: new WritableStream<Uint8Array>({ write: (chunk) => { ws.send(chunk); } }),
              peerId: `peer-${acpConnects}`,
              close: async () => ws.close(),
            });
          },
          message(ws, frame) {
            void ws.data?.feed.write(typeof frame === 'string' ? new TextEncoder().encode(frame) : new Uint8Array(frame)).catch(() => undefined);
          },
          close(ws) {
            activeSockets.delete(ws);
            void ws.data?.feed.close().catch(() => undefined);
          },
        },
      });

      const startNexus = async (runTurn: (turn: AcpTurnContext) => Promise<void>) => {
        const abort = new AbortController();
        let accept!: (handler: AcpConnectionHandler) => void;
        const accepted = new Promise<AcpConnectionHandler>((resolve) => { accept = resolve; });
        const done = runAcpServer({
          shutdownSignal: abort.signal,
          hasSession: (id) => id === sessionId,
          transportFactory: async (handler) => {
            accept(handler);
            return { kind: 'websocket', address: 'loopback', close: async () => {} };
          },
          runTurn,
        });
        const handler = await accepted;
        currentHandler = handler;
        servers.push({ abort, done });
        return {
          async stop() {
            if (currentHandler === handler) currentHandler = null;
            for (const ws of [...activeSockets]) ws.close();
            activeSockets.clear();
            abort.abort();
            await done;
          },
        };
      };

      const localStorage = makeStorage();
      localStorage.setItem('elanous.pwa.debug.forward', 'off');
      const sessionStorage = makeStorage();
      const windowTarget = Object.assign(new EventTarget(), {
        localStorage,
        sessionStorage,
        innerWidth: 1200,
        setTimeout,
        clearTimeout,
        navigator: { language: 'en-US', platform: 'MacIntel', userAgent: 'ElanousSim' },
        location: { href: `http://127.0.0.1:${socket.port}/app/chat?session=${sessionId}`, search: `?session=${sessionId}`, hash: '' },
        history: { state: null, replaceState() {} },
      });
      const documentTarget = Object.assign(new EventTarget(), { visibilityState: 'visible' });
      const globals: Record<string, unknown> = {
        window: windowTarget,
        document: documentTarget,
        localStorage,
        navigator: windowTarget.navigator,
        IS_REACT_ACT_ENVIRONMENT: true,
      };
      const originalDescriptors = Object.getOwnPropertyDescriptors(globalThis);
      for (const [key, value] of Object.entries(globals)) {
        Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
      }

      const baseUrl = `http://127.0.0.1:${socket.port}`;
      const pageClient = new DaemonClient({ baseUrl, token: '', provider: '' } as never);
      const otherClient = new DaemonClient({ baseUrl, token: '', provider: '' } as never);
      const extraConnections: Array<{ close(): void }> = [];
      let tree: ReturnType<typeof create> | undefined;

      try {
        let toolRuns = 0;
        let holdHalf!: () => void;
        const halfStarted = new Promise<void>((resolve) => { holdHalf = resolve; });
        let releaseHalf!: () => void;
        const halfHold = new Promise<void>((resolve) => { releaseHalf = resolve; });
        releases.push(releaseHalf);

        const nexus1 = await startNexus(async (turn) => {
          if (turn.userText === 'ask-approval') {
            const dispatch = acpApprovalGatedDispatch(
              turn,
              async () => { toolRuns += 1; return 'ok'; },
              new AbortController().signal,
            );
            await dispatch('Bash', { command: 'echo ok' }, { callId: 'approval-1' } as never);
            await turn.push('Approved');
            return;
          }
          if (turn.userText === 'Q1') {
            await turn.push('Half');
            holdHalf();
            await halfHold;
          }
        });

        const daemon = {
          client: pageClient,
          sessionId,
          config: { baseUrl, provider: '', token: '' },
          setSessionId() {},
          setConfig() {},
        };

        await act(async () => {
          tree = create(createElement(DaemonContext.Provider, { value: daemon }, createElement(ChatLayout)));
        });

        const bubbles = () => (tree!.root.findByType(ChatHistory).props.messages as Array<{
          role: string; text: string; streaming?: boolean; incomplete?: boolean;
        }>).map((m) => `${m.role}${m.streaming ? '…' : m.incomplete ? '~' : ':'}${m.text}`);

        const textNodes = (): string[] => (tree!.root.findAll((node: { children?: unknown[] }) =>
          Array.isArray(node.children) && node.children.some((c) => typeof c === 'string'),
        ) as Array<{ children: unknown[] }>).flatMap((node) => node.children.filter((c): c is string => typeof c === 'string'));

        const sheet = () => tree!.root.findByType(ToolApprovalSheet).props as {
          request: { toolCall: { toolCallId: string } } | null;
          interruptedRequest: { toolCall: { toolCallId: string } } | null;
          onChoose: (req: unknown, kind: string) => void;
        };

        await until(() => acpConnects >= 1 && bubbles().includes('user:Q0'), 'chat page did not open and restore Q0');

        // 1. E2 setup: an approval card is shown and answered BEFORE the connection is lost.
        const peer1 = otherClient.connectAcp({ sessionId });
        extraConnections.push(peer1);
        await peer1.ready;
        const approvalTurn = peer1.send('session/prompt', {
          sessionId,
          prompt: [{ type: 'text', text: 'ask-approval' }],
          _meta: { elanous: { chatWidgets: true } },
        });
        await until(() => sheet().request?.toolCall.toolCallId === 'approval-1', 'approval card did not open before disconnect');
        await act(async () => { sheet().onChoose(sheet().request, 'allow_once'); });
        await approvalTurn;
        await until(() => bubbles().includes('assistant:Approved'), 'approval answer did not finish');
        assert.equal(toolRuns, 1, 'approved tool should run once');
        assert.equal(sheet().request, null, 'answered approval card should close');

        // 2. U1 + #54130: start a streaming answer ('Half') from the chat input, then restart the nexus while open.
        await act(async () => { void tree!.root.findByType(ChatInput).props.onSubmit('Q1'); });
        await halfStarted;
        await until(() => bubbles().includes('assistant…Half'), 'cut-off answer did not start streaming');

        // Simulate nexus restart (U1)
        const connectsBeforeRestart = acpConnects;
        await nexus1.stop();
        peer1.close();

        // #54130: cut-off answer stays on screen with "The answer was cut off" (not "Answer failed")
        await until(() => bubbles().includes('assistant~Half'), 'cut-off answer did not stay marked incomplete');
        const cutWords = textNodes();
        assert.ok(cutWords.some((t) => t.includes('Half')), '#54130: cut-off answer text disappeared');
        assert.ok(cutWords.includes('The answer was cut off'), '#54130: missing "The answer was cut off" status');
        assert.ok(!cutWords.includes('Answer failed'), '#54130: cut-off answer showed "Answer failed"');

        // Update store with the finished answer + missed Q2/A2 while disconnected, then start nexus2.
        releaseHalf();
        clearHalfAnswer(sessionId);
        store.set(sessionId, [
          { role: 'user', content: 'Q0' },
          { role: 'assistant', content: 'Approved' },
          { role: 'user', content: 'Q1' },
          { role: 'assistant', content: 'Half and whole' },
          { role: 'user', content: 'Q2' },
          { role: 'assistant', content: 'A2' },
        ]);
        const nexus2 = await startNexus(async () => {});

        // C1: chat page opens a new connection by itself (no manual online/visibility event) and shows missed answers once.
        await until(() => acpConnects > connectsBeforeRestart, 'C1: chat page did not reopen connection by itself');
        const expectedCaughtUp = ['user:Q0', 'assistant:Approved', 'user:Q1', 'assistant:Half and whole', 'user:Q2', 'assistant:A2'];
        await until(() => JSON.stringify(bubbles()) === JSON.stringify(expectedCaughtUp),
          `C1: expected ${JSON.stringify(expectedCaughtUp)}, got ${JSON.stringify(bubbles())}`);

        // E2: previously answered approval card does NOT come back after reconnect.
        assert.equal(sheet().request, null, 'E2: answered approval card came back as pending');
        assert.equal(sheet().interruptedRequest, null, 'E2: answered approval card came back as interrupted');

        // C1 ("once"): a second nexus restart with the same store does not duplicate any answer.
        const connectsBeforeSecond = acpConnects;
        await nexus2.stop();
        const nexus3 = await startNexus(async () => {});

        await until(() => acpConnects > connectsBeforeSecond, 'C1: chat page did not reopen after second restart');
        await act(async () => { await wait(80); });
        assert.deepEqual(bubbles(), expectedCaughtUp, 'C1: answers must appear exactly once across reconnects');

        // E1: an answer still being written when the page returns continues in one bubble.
        // Start a streaming turn on nexus4 before reconnecting so the page catches it mid-flight on reconnect.
        store.set(sessionId, [
          ...store.get(sessionId)!,
          { role: 'user', content: 'Q3' },
        ]);
        const connectsBeforeE1 = acpConnects;
        await nexus3.stop();
        let holdE1!: () => void;
        const e1Started = new Promise<void>((resolve) => { holdE1 = resolve; });
        let releaseE1!: () => void;
        const e1Hold = new Promise<void>((resolve) => { releaseE1 = resolve; });
        releases.push(releaseE1);
        const nexus4 = await startNexus(async (turn) => {
          if (turn.userText === 'still-writing') {
            await turn.push('Still writ');
            holdE1();
            await e1Hold;
            await turn.push('ing');
          }
        });
        const peer4 = otherClient.connectAcp({ sessionId });
        extraConnections.push(peer4);
        await peer4.ready;
        const e1Turn = peer4.send('session/prompt', {
          sessionId,
          prompt: [{ type: 'text', text: 'still-writing' }],
        });
        await e1Started;

        await until(() => acpConnects > connectsBeforeE1, 'E1: chat page did not reconnect while answer was being written');
        await until(() => bubbles().includes('assistant…Still writ'),
          `E1: expected in-progress bubble, got ${JSON.stringify(bubbles())}`);

        releaseE1();
        await e1Turn;
        await until(() => bubbles().includes('assistant:Still writing'),
          `E1: expected finished single bubble, got ${JSON.stringify(bubbles())}`);

        const finalBubbles = bubbles();
        assert.deepEqual(finalBubbles, [
          'user:Q0',
          'assistant:Approved',
          'user:Q1',
          'assistant:Half and whole',
          'user:Q2',
          'assistant:A2',
          'user:Q3',
          'assistant:Still writing',
        ]);
        assert.equal(finalBubbles.filter((b) => b.includes('Still')).length, 1, 'E1: answer must continue in one bubble');

        ctx.recorder.event('chat.reconnects-itself', {
          seed: ctx.seed,
          acpConnects,
          toolRuns,
          bubbles: finalBubbles,
        });

        await nexus4.stop();
        return { ok: true };
      } catch (error) {
        return { ok: false, diff: error instanceof Error ? error.message : String(error) };
      } finally {
        clearHalfAnswer(sessionId);
        for (const release of releases) release();
        try { await act(async () => { tree?.unmount(); }); } catch {}
        _resetDebugForwarderForTest();
        for (const conn of extraConnections) { try { conn.close(); } catch {} }
        for (const ws of [...activeSockets]) { try { ws.close(); } catch {} }
        activeSockets.clear();
        for (const srv of servers) {
          srv.abort.abort();
          try { await srv.done; } catch {}
        }
        await socket.stop(true);
        for (const key of Object.keys(globals)) {
          if (originalDescriptors[key]) Object.defineProperty(globalThis, key, originalDescriptors[key]);
          else Reflect.deleteProperty(globalThis, key);
        }
      }
    },
  },
];
