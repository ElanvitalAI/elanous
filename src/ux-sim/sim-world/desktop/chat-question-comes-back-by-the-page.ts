// CHAT-QUESTION-COMES-BACK-BY-THE-PAGE — The page restores open questions after a connection cut.
// Drives the real ChatLayout, DaemonClient, ToolApprovalSheet, ChatHistory, ChatMessageView, and runAcpServer
// over loopback HTTP + WebSocket; only the connection cut and model turns are synthetic.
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
// Polling yields to real network and React events.
const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'CHAT-QUESTION-COMES-BACK-BY-THE-PAGE',
    title: 'The chat page opens its lost connection again and shows what it missed, once',
    async run(ctx) {
      setDebugEnabled(false);
      const { ChatLayout } = await import('../../../../apps/pwa/src/components/chat/ChatLayout.js');
      const { ChatHistory } = await import('../../../../apps/pwa/src/components/chat/ChatHistory.js');
      const { ToolApprovalSheet } = await import('../../../../apps/pwa/src/components/tool-approval/ToolApprovalSheet.js');
      const { DaemonContext } = await import('../../../../apps/pwa/src/components/providers/DaemonProvider.js');
      const { createElement } = requirePwa('react');
      const { act, create } = requirePwa('react-test-renderer');

      // source: src/ux-sim/sim-world/desktop/chat-reconnects-itself.ts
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
          if (turn.userText === 'timed' || turn.userText === 'pinned') {
            const dispatch = acpApprovalGatedDispatch(
              // source: src/ux-sim/sim-world/desktop/chat-question-survives-reconnect.ts (timed approval fixture)
              turn.userText === 'timed' ? { ...turn, approveTool: req => turn.approveTool!({ ...req, timeoutMs: 10000 }) } : turn,
              async () => { toolRuns += 1; return 'ok'; },
              new AbortController().signal,
            );
            // Reaches another program, so it is asked about; a harmless command runs without a question. The scene never runs it.
            await dispatch('Bash', { command: 'osascript -e beep' }, { callId: 'approval-1' } as never);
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

        // C1: a timed approval remains pending on the daemon while the page's socket is cut.
        const peer1 = otherClient.connectAcp({ sessionId });
        extraConnections.push(peer1);
        await peer1.ready;
        const ask = (text: string, attended: boolean) => peer1.send('session/prompt', {
          sessionId, prompt: [{ type: 'text', text }],
          ...(attended ? { _meta: { elanous: { chatWidgets: true } } } : {}),
        });
        const firstTurn = ask('timed', false);
        await until(() => sheet().request?.toolCall.toolCallId === 'approval-1', 'timed question did not open');
        const first = sheet().request! as { timeoutMs: number; toolCall: { toolCallId: string } };
        // source: src/ux-sim/sim-world/desktop/chat-question-survives-reconnect.ts
        assert.ok(first.timeoutMs > 0 && first.timeoutMs <= 10000);
        const beforeCut = acpConnects;
        // Allow elapsed time to be observable in the returned deadline.
        // source: src/ux-sim/sim-world/desktop/chat-question-survives-reconnect.ts
        await act(async () => { await wait(250); });
        // Cut only the page, not the peer that owns the pending turn.
        [...activeSockets][0]!.close();
        await until(() => acpConnects > beforeCut, 'page did not reconnect itself');
        await until(() => sheet().request !== null && sheet().request !== first, 'timed question did not return');
        const returned = sheet().request! as { timeoutMs: number; toolCall: { toolCallId: string } };
        assert.equal(returned.toolCall.toolCallId, 'approval-1');
        // source: src/ux-sim/sim-world/desktop/chat-question-survives-reconnect.ts
        assert.ok(returned.timeoutMs > 0 && returned.timeoutMs < first.timeoutMs - 100, 'remaining time was not preserved');
        await act(async () => { sheet().onChoose(sheet().request, 'allow_once'); });
        await firstTurn;
        assert.equal(toolRuns, 1, 'one yes must execute the action exactly once');

        // E1: attended chat has no deadline (graphs/policies/tool-approval.yaml).
        const secondTurn = ask('pinned', true);
        await until(() => sheet().request?.toolCall.toolCallId === 'approval-1', 'pinned question did not open');
        const pinned = sheet().request! as { timeoutMs: number | null; toolCall: { toolCallId: string } };
        assert.equal(pinned.timeoutMs, null);
        const beforeSecondCut = acpConnects;
        // The original page socket was removed; the most recent socket belongs to its replacement.
        [...activeSockets].at(-1)!.close();
        await until(() => acpConnects > beforeSecondCut, 'page did not reconnect a second time');
        await until(() => sheet().request !== null && sheet().request !== pinned, 'pinned question did not return');
        const pinnedAgain = sheet().request! as { timeoutMs: number | null; toolCall: { toolCallId: string } };
        assert.equal(pinnedAgain.toolCall.toolCallId, 'approval-1');
        assert.equal(pinnedAgain.timeoutMs, null);
        await act(async () => { sheet().onChoose(sheet().request, 'allow_once'); });
        await secondTurn;
        assert.equal(toolRuns, 2, 'each approval must run exactly once');
        ctx.recorder.event('chat.page.question.reconnected', { timed: true, pinned: true, toolRuns: 2 });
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
        for (const srv of servers) { srv.abort.abort(); try { await srv.done; } catch {} }
        await socket.stop(true);
        for (const key of Object.keys(globals)) {
          if (originalDescriptors[key]) Object.defineProperty(globalThis, key, originalDescriptors[key]);
          else Reflect.deleteProperty(globalThis, key);
        }
      }
    },
  },
];
