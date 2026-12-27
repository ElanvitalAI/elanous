import { expect, spyOn, test } from 'bun:test';
import * as acp from '@agentclientprotocol/sdk';
import type { ClientCapabilities } from '@agentclientprotocol/sdk';
import { createInProcessAcpBridge } from '../tui-client/acp-transport-local.js';
import { WEBTERM_EXT_METHOD_ALLOWLIST,  runAcpServer, getActiveAcpBroadcaster, getActiveAcpFeedbackBroadcaster, getActiveAcpAllSessionsFeedbackBroadcaster } from './server.js';
import type { FeedbackEnvelope } from '../feedback/envelope.js';
import type { AcpConnectionHandler, AcpTransportServer } from './transport/index.js';
import { debug } from '../debug/log.js';
import { acpApprovalGatedDispatch } from './core-turn-bridge.js';

const feedback = (sessionId: string): FeedbackEnvelope => ({
  envelopeVersion: 1, sessionId, blockId: 'turn-1', kind: 'hud.segment',
  phase: 'update', emittedAt: Date.now(), seq: 1, asciiFallback: [],
  payload: { key: 'test', value: 'ready' },
});

function content(chunks: unknown[], kind: string): string[] {
  return chunks.flatMap((u) => {
    const update = u as { sessionUpdate: string; content?: { text?: string } };
    return update.sessionUpdate === kind && update.content?.text ? [update.content.text] : [];
  });
}

test('DEBUG-GATE-INSIDE-LOG: lazy payload evaluation waits for logger gates', () => {
  const previousLevel = debug.level();
  const previousDiagEnabled = debug.isDiagEnabled();
  const previousRenderSuppressed = debug.isRenderSuppressed();
  const records: { category: string; event: string }[] = [];
  const unregister = debug.registerSink({ emit: ({ category, event }) => { records.push({ category, event }); } } as Parameters<typeof debug.registerSink>[0]);
  let evaluated = 0;
  try {
    debug.setLevel('off');
    debug.log('acp.test', 'lazy-off', () => { evaluated += 1; return { value: 'unused' }; });
    expect(evaluated).toBe(0);

    debug.setDiagEnabled(true);
    debug.setRenderSuppressed(true);
    debug.log('render.frame', 'lazy-muted', () => { evaluated += 1; return { value: 'muted' }; });
    expect(evaluated).toBe(0);

    debug.setRenderSuppressed(false);
    debug.log('acp.test', 'lazy-on', () => { evaluated += 1; return { value: 'used' }; });
    expect(evaluated).toBe(1);

    debug.setLevel('trail');
    debug.log('acp.test', 'eager-trail', { value: 'preserved' });
    expect(records.some(({ category, event }) => category === 'acp.test' && event === 'eager-trail')).toBe(true);
  } finally {
    unregister();
    debug.setRenderSuppressed(previousRenderSuppressed);
    debug.setDiagEnabled(previousDiagEnabled);
    debug.setLevel(previousLevel);
  }
});

test('ordinary ACP prompt broadcasts ordered turn boundaries', async () => {
  const bridge = createInProcessAcpBridge();
  const abort = new AbortController();
  const updates: Array<{ sessionUpdate: string; content?: { text?: string }; _meta?: { elanousTurn?: { phase: string; text?: string; stopReason?: string } } }> = [];
  const server = runAcpServer({
    shutdownSignal: abort.signal,
    transportFactory: async (onConnection: AcpConnectionHandler): Promise<AcpTransportServer> => {
      void onConnection({ readable: bridge.a.readable, writable: bridge.a.writable,
        peerId: 'prompt-boundary-test', close: async () => { try { await bridge.a.writable.close(); } catch {} } });
      return { kind: 'in-process', address: 'test://prompt-boundary',
        close: async () => { try { await bridge.a.writable.close(); } catch {} } };
    },
    runTurn: async ({ push }) => { await push('half'); await push(' answer'); },
  });
  const client = acp.client({ name: 'test' })
    .onNotification(acp.methods.client.session.update, ({ params }) => { updates.push(params.update as unknown as typeof updates[number]); })
    .onRequest(acp.methods.client.session.requestPermission, async () => ({ outcome: { outcome: 'cancelled' as const } }))
    .connect(acp.ndJsonStream(bridge.b.writable, bridge.b.readable));
  try {
    await client.agent.request(acp.methods.agent.initialize, { protocolVersion: 1, clientCapabilities: {} });
    const { sessionId } = await client.agent.request(acp.methods.agent.session.new, { cwd: process.cwd(), mcpServers: [] });
    await client.agent.request(acp.methods.agent.session.prompt, { sessionId, prompt: [{ type: 'text', text: 'hello' }] });
    expect(updates.filter((update) => update.sessionUpdate === 'agent_message_chunk').map((update) => update._meta?.elanousTurn ?? update.content?.text)).toEqual([
      { phase: 'begin' }, 'half', ' answer', { phase: 'end', text: 'half answer', stopReason: 'end_turn' },
    ]);
  } finally {
    abort.abort();
    await server;
  }
});

test('loading a running session replays its current answer to the attaching peer', async () => {
  const bridge = createInProcessAcpBridge();
  const observerBridge = createInProcessAcpBridge();
  const abort = new AbortController();
  const updates: any[] = [];
  let started!: () => void;
  const streaming = new Promise<void>((resolve) => { started = resolve; });
  let finish!: () => void;
  const hold = new Promise<void>((resolve) => { finish = resolve; });
  const server = runAcpServer({
    shutdownSignal: abort.signal,
    transportFactory: async (onConnection: AcpConnectionHandler): Promise<AcpTransportServer> => {
      void onConnection({ readable: bridge.a.readable, writable: bridge.a.writable,
        peerId: 'reload-test', close: async () => { try { await bridge.a.writable.close(); } catch {} } });
      void onConnection({ readable: observerBridge.a.readable, writable: observerBridge.a.writable,
        peerId: 'reload-observer', close: async () => { try { await observerBridge.a.writable.close(); } catch {} } });
      return { kind: 'in-process', address: 'test://reload', close: async () => { try { await bridge.a.writable.close(); } catch {} } };
    },
    runTurn: async ({ push }) => { await push('half answer'); started(); await hold; },
  });
  const client = acp.client({ name: 'test' })
    .onRequest(acp.methods.client.session.requestPermission, async () => ({ outcome: { outcome: 'cancelled' as const } }))
    .connect(acp.ndJsonStream(bridge.b.writable, bridge.b.readable));
  const observer = acp.client({ name: 'observer' })
    .onNotification(acp.methods.client.session.update, ({ params }) => { updates.push(params.update); })
    .onRequest(acp.methods.client.session.requestPermission, async () => ({ outcome: { outcome: 'cancelled' as const } }))
    .connect(acp.ndJsonStream(observerBridge.b.writable, observerBridge.b.readable));
  try {
    await observer.agent.request(acp.methods.agent.initialize, { protocolVersion: 1, clientCapabilities: {} });
    await client.agent.request(acp.methods.agent.initialize, { protocolVersion: 1, clientCapabilities: {} });
    const { sessionId } = await client.agent.request(acp.methods.agent.session.new, { cwd: process.cwd(), mcpServers: [] });
    const prompt = client.agent.request(acp.methods.agent.session.prompt, { sessionId, prompt: [{ type: 'text', text: 'hello' }] });
    await streaming;
    updates.length = 0;
    await observer.agent.request(acp.methods.agent.session.load, { sessionId, cwd: process.cwd(), mcpServers: [] });
    expect(updates.map((u) => u._meta?.elanousTurn ?? u.content?.text)).toEqual([
      { phase: 'begin', text: 'half answer' },
    ]);
    finish();
    await prompt;
  } finally {
    finish(); abort.abort(); await server;
  }
});

test('webterm :agent broadcasts ordered turn boundaries after its stream', async () => {
  const bridge = createInProcessAcpBridge();
  const abort = new AbortController();
  const updates: Array<{ sessionUpdate: string; content?: { text?: string }; _meta?: { elanousTurn?: { phase: string; text?: string; stopReason?: string } } }> = [];
  const server = runAcpServer({
      extMethodAllowlist: WEBTERM_EXT_METHOD_ALLOWLIST,
    shutdownSignal: abort.signal,
    transportFactory: async (onConnection: AcpConnectionHandler): Promise<AcpTransportServer> => {
      void onConnection({ readable: bridge.a.readable, writable: bridge.a.writable,
        peerId: 'turn-end-test', close: async () => { try { await bridge.a.writable.close(); } catch {} } });
      return { kind: 'in-process', address: 'test://turn-end',
        close: async () => { try { await bridge.a.writable.close(); } catch {} } };
    },
    runTurn: async () => {},
    runAgentTurn: async ({ sessionId, onTextDelta, onToolCall, onToolResultMeta }) => {
      onTextDelta?.('초안', '초안');
      onToolCall?.({ id: 'tool-1', name: 'demo', args: {} });
      onToolResultMeta?.({ id: 'tool-1', name: 'demo', ok: true, summary: 'done' });
      onTextDelta?.(' 최종', '초안 최종');
      return { sessionId, markdown: '초안 최종', modelLabel: 'test', stopReason: 'end_turn', contextLines: 0 };
    },
  });
  const client = acp.client({ name: 'test' })
    .onNotification(acp.methods.client.session.update, ({ params: notification }) => { updates.push(notification.update as unknown as typeof updates[number]); })
    .onRequest(acp.methods.client.session.requestPermission, async () => ({ outcome: { outcome: 'cancelled' as const } }))
    .connect(acp.ndJsonStream(bridge.b.writable, bridge.b.readable));
  try {
    await client.agent.request(acp.methods.agent.initialize, { protocolVersion: 1, clientCapabilities: {} });
    const { sessionId } = await client.agent.request(acp.methods.agent.session.new, { cwd: process.cwd(), mcpServers: [] });
    await client.agent.request('terminal/repl/exec', { sessionId, terminalId: 'term-test', line: ':agent hi' });
    expect(updates.map((update) => update.sessionUpdate)).toEqual([
      'agent_message_chunk', 'agent_message_chunk', 'tool_call', 'tool_call_update',
      'agent_message_chunk', 'agent_message_chunk',
    ]);
    expect(updates[0]?._meta?.elanousTurn).toEqual({ phase: 'begin' });
    expect(updates.at(-1)?._meta?.elanousTurn).toEqual({ phase: 'end', text: '초안 최종', stopReason: 'end_turn' });
  } finally {
    abort.abort();
    await server;
  }
});

test('runAcpServer routes filtered and enabled terminal attachment diagnostics through debug.log', async () => {
  const bridge = createInProcessAcpBridge();
  const abort = new AbortController();
  const previousLevel = debug.level();
  const previousDiagEnabled = debug.isDiagEnabled();
  const records: { category: string; event: string; data?: unknown }[] = [];
  let lazyPayloadEvaluations = 0;
  const originalLog = debug.log.bind(debug);
  const logSpy = spyOn(debug, 'log').mockImplementation((category, event, data, opts) => {
    if (category === 'webterm.acp' && event === 'repl.attachments.dropped' && typeof data === 'function') {
      const lazyPayload = data as () => unknown;
      originalLog(category, event, () => {
        lazyPayloadEvaluations += 1;
        return lazyPayload();
      }, opts);
      return;
    }
    originalLog(category, event, data, opts);
  });
  const unregister = debug.registerSink({ emit: (record) => { records.push(record); } } as Parameters<typeof debug.registerSink>[0]);
  debug.setLevel('off');
  debug.setDiagEnabled(false);
  const server = runAcpServer({
      extMethodAllowlist: WEBTERM_EXT_METHOD_ALLOWLIST,
    shutdownSignal: abort.signal,
    transportFactory: async (onConnection: AcpConnectionHandler): Promise<AcpTransportServer> => {
      void onConnection({
        readable: bridge.a.readable,
        writable: bridge.a.writable,
        peerId: 'lazy-log-test',
        close: async () => { try { await bridge.a.writable.close(); } catch { /* closed */ } },
      });
      return {
        kind: 'in-process', address: 'test://lazy-log',
        close: async () => { try { await bridge.a.writable.close(); } catch { /* closed */ } },
      };
    },
    runTurn: async () => {},
  });
  const client = acp.client({ name: 'test' })
    .onNotification(acp.methods.client.session.update, () => {})
    .onRequest(acp.methods.client.session.requestPermission, async () => ({ outcome: { outcome: 'cancelled' as const } }))
    .connect(acp.ndJsonStream(bridge.b.writable, bridge.b.readable));
  try {
    await client.agent.request(acp.methods.agent.initialize, { protocolVersion: 1, clientCapabilities: {} });
    const { sessionId } = await client.agent.request(acp.methods.agent.session.new, { cwd: process.cwd(), mcpServers: [] });
    await client.agent.request('terminal/repl/exec', {
      sessionId, line: ':help', attachments: [{}],
    });
    expect(logSpy.mock.calls.some(([category, event]) => category === 'webterm.acp' && event === 'repl.attachments.dropped')).toBe(true);
    expect(records.some(({ category, event }) => category === 'webterm.acp' && event === 'repl.attachments.dropped')).toBe(false);
    expect(lazyPayloadEvaluations).toBe(0);

    debug.setDiagEnabled(true);
    await client.agent.request('terminal/repl/exec', {
      sessionId, line: ':help', attachments: [{}],
    });
    expect(lazyPayloadEvaluations).toBe(1);
    const dropped = records.find(({ category, event }) => category === 'webterm.acp' && event === 'repl.attachments.dropped');
    expect(dropped?.data).toMatchObject({
      sessionId, requestedCount: 1, acceptedCount: 0, droppedCount: 1,
    });
  } finally {
    abort.abort();
    await server;
    unregister();
    logSpy.mockRestore();
    debug.setDiagEnabled(previousDiagEnabled);
    debug.setLevel(previousLevel);
  }
});

test('plain initialize sees model text and real thought, never feedback; aware peer alone receives per-session and HUD envelopes', async () => {
  const bridges = [createInProcessAcpBridge(), createInProcessAcpBridge()];
  const updates: unknown[][] = [[], []];
  const abort = new AbortController();
  const log = spyOn(debug, 'log');
  const previousLevel = debug.level();
  debug.setLevel('off');
  const server = runAcpServer({
      extMethodAllowlist: WEBTERM_EXT_METHOD_ALLOWLIST,
    shutdownSignal: abort.signal,
    transportFactory: async (onConnection: AcpConnectionHandler): Promise<AcpTransportServer> => {
      bridges.forEach((bridge, i) => {
        void onConnection({
          readable: bridge.a.readable, writable: bridge.a.writable,
          peerId: `peer-${i}`,
          close: async () => { try { await bridge.a.writable.close(); } catch { /* closed */ } },
        });
      });
      return {
        kind: 'in-process', address: 'test://feedback',
        close: async () => {
          for (const bridge of bridges) {
            try { await bridge.a.writable.close(); } catch { /* closed */ }
          }
        },
      };
    },
    runTurn: async (turn) => {
      await turn.push('model response');
      await turn.pushSessionUpdate({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'real reasoning' } });
    },
  });
  const clients = bridges.map((bridge, i) => acp.client({ name: 'test' })
    .onNotification(acp.methods.client.session.update, ({ params: notification }) => { updates[i]!.push(notification.update); })
    .onRequest(acp.methods.client.session.requestPermission, async () => ({ outcome: { outcome: 'cancelled' as const } }))
    .connect(acp.ndJsonStream(bridge.b.writable, bridge.b.readable)));
  try {
    const awareCaps = { _meta: { elanous: { ui: { showToast: true } } } } as unknown as ClientCapabilities;
    await clients[0]!.agent.request(acp.methods.agent.initialize, { protocolVersion: 1, clientCapabilities: awareCaps });
    const { sessionId } = await clients[0]!.agent.request(acp.methods.agent.session.new, { cwd: process.cwd(), mcpServers: [] });
    await clients[1]!.agent.request(acp.methods.agent.initialize, { protocolVersion: 1, clientCapabilities: {} });
    await clients[1]!.agent.request(acp.methods.agent.session.load, { sessionId, cwd: process.cwd(), mcpServers: [] });
    await clients[1]!.agent.request(acp.methods.agent.session.prompt, { sessionId, prompt: [{ type: 'text', text: 'hello' }] });
    const send = getActiveAcpFeedbackBroadcaster();
    expect(send).not.toBeNull();
    expect(await send!(sessionId, feedback(sessionId))).toEqual({ delivered: 1 });
    const hud = getActiveAcpAllSessionsFeedbackBroadcaster();
    expect(await hud!(feedback(sessionId))).toEqual({ delivered: 1, fannedTo: 1 });
    for (let i = 0; i < 50 && content(updates[0]!, 'agent_thought_chunk').filter((s) => s.startsWith('[elanous/feedback/emit] turn-1')).length < 2; i++) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    expect(content(updates[0]!, 'agent_thought_chunk').filter((s) => s.startsWith('[elanous/feedback/emit] turn-1'))).toHaveLength(2);
    expect(content(updates[1]!, 'agent_thought_chunk')).toContain('real reasoning');
    expect(content(updates[1]!, 'agent_thought_chunk').join('')).not.toContain('elanous/feedback/emit');
    expect(content(updates[1]!, 'agent_message_chunk')).toContain('model response');
    const plainSession = (await clients[1]!.agent.request(acp.methods.agent.session.new, { cwd: process.cwd(), mcpServers: [] })).sessionId;
    expect(await send!(plainSession, feedback(plainSession))).toEqual({ delivered: 0 });
    expect(await hud!(feedback(sessionId))).toEqual({ delivered: 1, fannedTo: 1 });
    const raw = getActiveAcpBroadcaster();
    const bypass = {
      sessionUpdate: 'agent_thought_chunk',
      content: { type: 'text', text: '[elanous/feedback/emit] raw-bypass' },
    };
    expect(await raw!(sessionId, bypass)).toEqual({ delivered: 1 });
    expect(await raw!(plainSession, bypass)).toEqual({ delivered: 0 });
    for (let i = 0; i < 50 && !content(updates[0]!, 'agent_thought_chunk').includes(bypass.content.text); i++) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    expect(content(updates[0]!, 'agent_thought_chunk')).toContain(bypass.content.text);
    expect(content(updates[1]!, 'agent_thought_chunk').join('')).not.toContain('elanous/feedback/emit');
    expect(log.mock.calls.some(([category]) => category === 'acp.peer.register')).toBe(true);
    expect(log.mock.calls.filter(([category, event]) => category === 'acp.envelope' && event === 'skipped-plain-client')).toEqual([
      ['acp.envelope', 'skipped-plain-client', { sessionId, kind: 'feedback' }],
      ['acp.envelope', 'skipped-plain-client', { sessionId: plainSession, kind: 'feedback' }],
    ]);
  } finally {
    abort.abort();
    await server;
    debug.setLevel(previousLevel);
    log.mockRestore();
  }
});

test('one approval permits one tool execution', async () => {
  const bridge = createInProcessAcpBridge();
  const abort = new AbortController();
  let executed = 0;
  let cards = 0;
  const server = runAcpServer({
    shutdownSignal: abort.signal,
    transportFactory: async (onConnection) => {
      void onConnection({ readable: bridge.a.readable, writable: bridge.a.writable, peerId: 'one-approval', close: async () => {} });
      return { kind: 'in-process', address: 'test://one-approval', close: async () => {} };
    },
    runTurn: async (turn) => {
      const dispatch = acpApprovalGatedDispatch(turn, async () => { executed++; return 'ran'; }, new AbortController().signal);
      await dispatch('Bash', { command: 'example' }, { callId: 'call-1' } as never);
    },
  });
  const client = acp.client({ name: 'test' })
    .onNotification(acp.methods.client.session.update, () => {})
    .onRequest(acp.methods.client.session.requestPermission, async ({ params }) => {
      cards++;
      expect(executed).toBe(0);
      return { outcome: { outcome: 'selected' as const, optionId: params.options.find((option) => option.kind === 'allow_once')!.optionId } };
    }).connect(acp.ndJsonStream(bridge.b.writable, bridge.b.readable));
  try {
    await client.agent.request(acp.methods.agent.initialize, { protocolVersion: 1, clientCapabilities: {} });
    const { sessionId } = await client.agent.request(acp.methods.agent.session.new, { cwd: '/tmp', mcpServers: [] });
    await client.agent.request(acp.methods.agent.session.prompt, { sessionId, prompt: [{ type: 'text', text: 'run' }] });
    expect(cards).toBe(1);
    expect(executed).toBe(1);
  } finally {
    client.close();
    abort.abort();
    await server;
  }
});

async function approvalPeers(timeoutMs = 700) {
  const abort = new AbortController();
  const bridges = [createInProcessAcpBridge(), createInProcessAcpBridge(), createInProcessAcpBridge()];
  const requests: Array<Array<{ params: any; reply: (value: any) => void }>> = [[], [], []];
  const results: unknown[] = [];
  const server = runAcpServer({ shutdownSignal: abort.signal, hasSession: () => true,
    transportFactory: async onConnection => {
      for (const [i, bridge] of bridges.entries()) void onConnection({ readable: bridge.a.readable, writable: bridge.a.writable,
        peerId: `approval-peer-${i}`, close: async () => {} });
      return { kind: 'in-process', address: 'test://approval-peers', close: async () => {} };
    },
    runTurn: async turn => { results.push(await turn.approveTool!({ toolCallId: 'waiting', toolName: 'Bash', timeoutMs })); },
  });
  const clients = bridges.map((bridge, i) => acp.client({ name: 'test' })
    .onNotification(acp.methods.client.session.update, () => {})
    .onRequest(acp.methods.client.session.requestPermission, ({ params }) => new Promise(resolve => { requests[i]!.push({ params, reply: resolve }); }))
    .connect(acp.ndJsonStream(bridge.b.writable, bridge.b.readable)));
  for (const client of clients) await client.agent.request(acp.methods.agent.initialize, { protocolVersion: 1, clientCapabilities: {} });
  const { sessionId } = await clients[0]!.agent.request(acp.methods.agent.session.new, { cwd: '/tmp', mcpServers: [] });
  const waitFor = async (condition: () => boolean) => {
    const until = Date.now() + 2000;
    while (!condition()) { if (Date.now() > until) throw new Error('timed out waiting for approval'); await Bun.sleep(5); }
  };
  const load = (index: number) => clients[index]!.agent.request(acp.methods.agent.session.load, { sessionId, cwd: '/tmp', mcpServers: [] });
  const prompt = () => clients[0]!.agent.request(acp.methods.agent.session.prompt, { sessionId, prompt: [{ type: 'text', text: 'run' }] }).catch(() => undefined);
  const answer = (i: number, kind: string) => {
    const card = requests[i]![0]!;
    card.reply({ outcome: { outcome: 'selected', optionId: card.params.options.find((o: any) => o.kind === kind).optionId } });
  };
  return { abort, bridges, clients, requests, results, waitFor, load, prompt, answer, async close() {
    abort.abort(); for (const client of clients) client.close(); await server;
  } };
}

test('pending approval returns after connection loss with its remaining deadline', async () => {
  const f = await approvalPeers(700);
  try {
    const turn = f.prompt();
    await f.waitFor(() => f.requests[0]!.length === 1);
    await Bun.sleep(160);
    f.clients[0]!.close();
    await Bun.sleep(30);
    await f.load(1);
    await f.waitFor(() => f.requests[1]!.length === 1);
    expect(f.requests[1]![0]!.params.toolCall.toolCallId).toBe('waiting');
    expect(f.requests[1]![0]!.params._meta.elanousApprovalTimeoutMs).toBeLessThan(600);
    expect(f.requests[1]![0]!.params._meta.elanousApprovalTimeoutMs).toBeGreaterThan(0);
    f.answer(1, 'allow_once');
    await f.waitFor(() => f.results.length === 1);
    expect(f.results).toEqual([{ allowed: true }]);
    await turn;
  } finally { await f.close(); }
});

test('unanswered reconnected approval expires as timeout', async () => {
  const f = await approvalPeers(250);
  try {
    void f.prompt(); await f.waitFor(() => f.requests[0]!.length === 1);
    f.clients[0]!.close(); await Bun.sleep(20); await f.load(1);
    await f.waitFor(() => f.requests[1]!.length === 1);
    await f.waitFor(() => f.results.length === 1);
    expect(f.results).toEqual([{ allowed: false, reason: 'timeout' }]);
    f.answer(1, 'allow_once'); await Bun.sleep(20);
    expect(f.results).toEqual([{ allowed: false, reason: 'timeout' }]);
  } finally { await f.close(); }
});

test('two screens answering the same approval accept only the first decision', async () => {
  const f = await approvalPeers();
  try {
    await f.load(1); void f.prompt();
    await f.waitFor(() => f.requests[0]!.length === 1 && f.requests[1]!.length === 1);
    f.answer(0, 'reject_once'); f.answer(1, 'allow_once');
    await f.waitFor(() => f.results.length === 1);
    expect(f.results).toEqual([{ allowed: false, reason: 'rejected' }]);
    await Bun.sleep(30);
    expect(f.results).toEqual([{ allowed: false, reason: 'rejected' }]);
  } finally { await f.close(); }
});

test('server shutdown refuses an unanswered approval', async () => {
  const f = await approvalPeers();
  try {
    void f.prompt(); await f.waitFor(() => f.requests[0]!.length === 1);
    f.abort.abort();
    await f.waitFor(() => f.results.length === 1);
    expect(f.results).toEqual([{ allowed: false, reason: 'cancelled' }]);
  } finally { await f.close(); }
});
