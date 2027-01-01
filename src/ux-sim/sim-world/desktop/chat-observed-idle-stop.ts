// Exercise the real ACP server and the PWA's foreign-turn observer through two WebSocket peers.
import { createRequire } from 'node:module';
import { onAPage } from '../browser/support/own-daemon.js';
import type { AcpConnectionHandler } from '../../../acp/transport/index.js';
import { runAcpServer } from '../../../acp/server.js';
import { DaemonClient } from '../../../../apps/pwa/src/lib/daemon-client.js';
import { runAcpForeignTurnObserver, runChatTurnAcp } from '../../../../apps/pwa/src/lib/chat-runtime.js';
import { setDebugEnabled } from '../../../../apps/pwa/src/lib/debug.js';
import type { ChatBlock } from '../../../../apps/pwa/src/lib/chat-message-types.js';
import type { SimWorldScenario } from '../types.js';

const pwa = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));
const { createElement, act } = pwa('react');
const { create } = pwa('react-test-renderer');

const wait = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));
async function until(predicate: () => boolean, label: string): Promise<void> {
  const deadline = Date.now() + 5000;
  while (!predicate()) {
    if (Date.now() >= deadline) throw new Error(`timed out: ${label}`);
    await wait(10);
  }
}

async function play() {
  const shutdown = new AbortController();
  let accept!: (handler: AcpConnectionHandler) => void;
  const accepting = new Promise<AcpConnectionHandler>(resolve => { accept = resolve; });
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  let resume!: () => void;
  const joined = new Promise<void>(resolve => { resume = resolve; });
  let started = false;
  let continued = false;
  let sawCancel = false;
  const server = runAcpServer({
    shutdownSignal: shutdown.signal, toolApproval: 'off', hasSession: () => true,
    runTurn: async turn => {
      await turn.push('half answer');
      started = true;
      await joined;
      await turn.push(' stays');
      await wait(5000);
      if (!turn.isAborted()) { await turn.push(' continues'); continued = true; }
      await held;
      sawCancel = turn.isAborted();
    },
    transportFactory: async handler => {
      accept(handler);
      return { kind: 'websocket', address: 'loopback', close: async () => {} };
    },
  });
  const handler = await accepting;
  type Peer = { feed: WritableStreamDefaultWriter<Uint8Array> };
  const socket = Bun.serve<Peer | undefined>({
    port: 0, hostname: '127.0.0.1',
    fetch: (req, srv) => srv.upgrade(req, { data: undefined }) ? undefined : new Response('no', { status: 400 }),
    websocket: {
      open(ws) {
        const inbound = new TransformStream<Uint8Array, Uint8Array>();
        ws.data = { feed: inbound.writable.getWriter() };
        void handler({ readable: inbound.readable, writable: new WritableStream<Uint8Array>({ write: chunk => { ws.send(chunk); } }), peerId: crypto.randomUUID(), close: async () => ws.close() });
      },
      message(ws, frame) { void ws.data!.feed.write(typeof frame === 'string' ? new TextEncoder().encode(frame) : new Uint8Array(frame)); },
      close(ws) { void ws.data?.feed.close().catch(() => undefined); },
    },
  });
  const clients = () => new DaemonClient({ baseUrl: `http://127.0.0.1:${socket.port}`, token: '', provider: '' } as never);
  const connections: ReturnType<DaemonClient['connectAcp']>[] = [];
  let dispose = () => {};
  let tree: any;
  try {
    const first = clients().connectAcp(); connections.push(first);
    const sessionId = await first.ready;
    if (!sessionId) throw new Error('first chat did not connect');
    const prompt = runChatTurnAcp(first, 'question', { sessionId } as never, {});
    await until(() => started, 'first text');
    const second = clients().connectAcp({ sessionId }); connections.push(second);
    let active = false;
    let blocks: ChatBlock[] = [];
    let reason: string | undefined;
    dispose = runAcpForeignTurnObserver(second, sessionId, {
      onPlaceholder: () => { active = true; return 'observed'; },
      onPartialBlocks: (_id, value) => { blocks = value; },
      onFinalize: (_id, info) => { active = false; reason = info?.stopReason; },
    });
    if (await second.ready !== sessionId) throw new Error('observer joined the wrong session');
    await until(() => active, 'observer joined active turn');
    const joinedText = blocks.find(b => b.kind === 'text');
    // Mount the actual chat against another real ACP connection, joining the same turn.
    const { ChatLayout } = await import('../../../../apps/pwa/src/components/chat/ChatLayout');
    const { ChatHistory } = await import('../../../../apps/pwa/src/components/chat/ChatHistory');
    const { DaemonContext } = await import('../../../../apps/pwa/src/components/providers/DaemonProvider');
    const client = clients();
    // HTTP endpoints and SSE are outside this scene; ACP remains the real client.
    client.fetchJson = async () => ({ messages: [] }) as never;
    client.fetchResponse = async () => Response.json({ items: [], decisions: [] });
    client.subscribeChatEvents = () => () => {};
    client.subscribeChatFeedbackEvents = () => () => {};
    const provider = { client, config: { baseUrl: `http://127.0.0.1:${socket.port}`, token: '', provider: '' }, sessionId, setSessionId() {}, setConfig() {} };
    await act(async () => { tree = create(createElement(DaemonContext.Provider, { value: provider }, createElement(ChatLayout))); });
    const stopCount = () => tree.root.findAllByProps({ 'data-elanous-action': 'chat-stop' }).length;
    const uiUntil = async (condition: () => boolean, label: string) => {
      const deadline = Date.now() + 5000;
      while (!condition()) {
        if (Date.now() >= deadline) throw new Error(`timed out: ${label}`);
        await act(async () => { await wait(10); });
      }
    };
    await uiUntil(() => stopCount() === 1, 'rendered Stop on join');
    const stopOnJoin = stopCount() === 1;
    resume();
    await until(() => blocks.some(b => b.kind === 'text' && b.text === 'half answer stays'), 'first observed delta');
    await uiUntil(() => tree.root.findByType(ChatHistory).props.messages.some((m: { text: string }) => m.text === 'half answer stays'), 'rendered observed delta');
    await act(async () => { await wait(3100); });
    const activeAfterSilence = active;
    // Flush React's work before reading the rendered control, while the model is still held.
    await act(async () => {});
    const stopAfterSilence = stopCount() === 1 && !continued;
    await until(() => continued, 'second words after silence');
    await second.send('session/cancel', { sessionId });
    await wait(30);
    release();
    await prompt;
    await until(() => !active, 'observer stop');
    await uiUntil(() => stopCount() === 0, 'rendered Stop removed after cancellation');
    const stopRemoved = stopCount() === 0;
    const text = blocks.filter(b => b.kind === 'text').map(b => b.text).join('');
    const third = clients().connectAcp({ sessionId }); connections.push(third);
    let lateActive = false;
    const disposeLate = runAcpForeignTurnObserver(third, sessionId, {
      onPlaceholder: () => { lateActive = true; return 'late'; }, onPartialBlocks: () => {},
    });
    await third.ready;
    await wait(50);
    disposeLate();
    return { stopOnJoin, stopAfterSilence, stopRemoved, joined: joinedText?.kind === 'text' && joinedText.text === 'half answer', activeAfterSilence, continued, sawCancel, stopped: !active && reason === 'cancelled', text, lateActive };
  } finally {
    if (tree) await act(async () => { tree.unmount(); });
    resume(); release(); dispose();
    for (const c of connections) c.close();
    await socket.stop(true); shutdown.abort(); await server;
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CHAT-OBSERVED-IDLE-STOP', title: 'A rejoined observer stays active across silence and can stop the answer',
  async run(ctx) {
    setDebugEnabled(false);
    const seen = await onAPage('http://127.0.0.1/app/chat', async () => {
      const saved = Object.getOwnPropertyDescriptor(globalThis, 'Element');
      Object.defineProperty(globalThis, 'Element', { configurable: true, value: window.Element });
      try { return await play(); } finally {
        if (saved) Object.defineProperty(globalThis, 'Element', saved);
        else delete (globalThis as { Element?: typeof Element }).Element;
      }
    });
    const checks = {
      C1: seen.activeAfterSilence === true && seen.stopOnJoin && seen.stopAfterSilence && seen.stopRemoved,
      C2: seen.sawCancel === true && seen.stopped === true && seen.text === 'half answer stays continues',
      E1: seen.joined === true,
      E2: seen.lateActive === false && seen.stopped === true,
      U1: seen.continued === true,
    };
    ctx.recorder.event('chat.observed-idle-stop', { checks, seen });
    return Object.values(checks).every(Boolean) ? { ok: true } : { ok: false, diff: JSON.stringify({ checks, seen }) };
  },
}];
