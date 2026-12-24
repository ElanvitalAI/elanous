import { expect, test } from 'bun:test';
import * as acp from '@agentclientprotocol/sdk';
import { createInProcessAcpBridge } from '../tui-client/acp-transport-local.js';
import { runAcpServer } from './server.js';
import { clear, read } from './half-answer.js';
import { appendMessage, createSession, loadSession } from '../session/index.js';
import type { AcpConnectionHandler, AcpTransportServer } from './transport/index.js';

test('ACP writes a snapshot as soon as a tool ends', async () => {
  const bridge = createInProcessAcpBridge();
  const stop = new AbortController();
  let started!: () => void;
  const ready = new Promise<void>(resolve => { started = resolve; });
  let finish!: () => void;
  const hold = new Promise<void>(resolve => { finish = resolve; });
  const server = runAcpServer({
    shutdownSignal: stop.signal,
    transportFactory: async (onConnection: AcpConnectionHandler): Promise<AcpTransportServer> => {
      void onConnection({ readable: bridge.a.readable, writable: bridge.a.writable, peerId: 'half-test', close: async () => { try { await bridge.a.writable.close(); } catch {} } });
      return { kind: 'in-process', address: 'test://half', close: async () => { try { await bridge.a.writable.close(); } catch {} } };
    },
    runTurn: async ({ push, pushToolResult }) => {
      await push('half answer');
      await pushToolResult!({ id: 'tool-1', name: 'command', result: 'done' });
      started();
      await hold;
    },
  });
  const client = acp.client({ name: 'half-test' })
    .onRequest(acp.methods.client.session.requestPermission, async () => ({ outcome: { outcome: 'cancelled' as const } }))
    .connect(acp.ndJsonStream(bridge.b.writable, bridge.b.readable));
  let sessionId = '';
  try {
    await client.agent.request(acp.methods.agent.initialize, { protocolVersion: 1, clientCapabilities: {} });
    ({ sessionId } = await client.agent.request(acp.methods.agent.session.new, { cwd: process.cwd(), mcpServers: [] }));
    const prompt = client.agent.request(acp.methods.agent.session.prompt, { sessionId, prompt: [{ type: 'text', text: 'hello' }] });
    await ready;
    expect(read(sessionId)).toMatchObject({ kind: 'found', answer: { text: 'half answer', tools: [{ id: 'tool-1', name: 'command', state: 'completed' }] } });
    finish();
    await prompt;
  } finally {
    finish(); stop.abort(); await server;
    if (sessionId) clear(sessionId);
  }
});

// Real Windows app: stop left 31 pieces on the screen, and reading the page again showed only the question. The service had not restarted.
for (const engine of ['nothing', 'an empty row', 'its own words'] as const) test(`a stopped answer is in the history at once when the engine saved ${engine}`, async () => {
  const sessionId = createSession().id;
  const bridge = createInProcessAcpBridge();
  const stop = new AbortController();
  const close = async () => { try { await bridge.a.writable.close(); } catch {} };
  let started!: () => void;
  const ready = new Promise<void>(resolve => { started = resolve; });
  let finish!: () => void;
  const hold = new Promise<void>(resolve => { finish = resolve; });
  const server = runAcpServer({
    shutdownSignal: stop.signal, hasSession: id => loadSession(id) !== null,
    transportFactory: async (onConnection: AcpConnectionHandler): Promise<AcpTransportServer> => {
      void onConnection({ readable: bridge.a.readable, writable: bridge.a.writable, peerId: 'stop-test', close });
      return { kind: 'in-process', address: 'test://stop', close };
    },
    runTurn: async ({ push }) => {
      await push('half answer');
      started();
      await hold;
      if (engine !== 'nothing') appendMessage(sessionId, { role: 'assistant', content: engine === 'its own words' ? 'half answer' : '', ts: new Date().toISOString(), replyFinal: false });
    },
  });
  const client = acp.client({ name: 'stop-test' })
    .onRequest(acp.methods.client.session.requestPermission, async () => ({ outcome: { outcome: 'cancelled' as const } }))
    .connect(acp.ndJsonStream(bridge.b.writable, bridge.b.readable));
  try {
    await client.agent.request(acp.methods.agent.initialize, { protocolVersion: 1, clientCapabilities: {} });
    await client.agent.request(acp.methods.agent.session.load, { sessionId, cwd: process.cwd(), mcpServers: [] });
    const prompt = client.agent.request(acp.methods.agent.session.prompt, { sessionId, prompt: [{ type: 'text', text: 'hello' }] });
    await ready;
    await client.agent.notify(acp.methods.agent.session.cancel, { sessionId });
    await Bun.sleep(20);
    finish();
    expect((await prompt).stopReason).toBe('cancelled');
    const said = loadSession(sessionId)!.messages.filter(m => m.role === 'assistant' && m.content !== '');
    expect(said.map(m => m.content)).toEqual(['half answer']);
    expect(said[0]!.halfAnswer !== undefined).toBe(engine !== 'its own words');
    expect(read(sessionId).kind).toBe('missing');
  } finally {
    finish(); stop.abort(); await server; clear(sessionId);
  }
});
