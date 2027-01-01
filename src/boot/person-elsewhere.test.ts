import { expect, test } from 'bun:test';
import * as acp from '@agentclientprotocol/sdk';
import { tmpdir } from 'node:os';
import { runAcpServer } from '../acp/server.js';
import type { AcpConnectionHandler } from '../acp/transport/types.js';
import { createWsBridge } from './ws-bridge.js';

// The real socket, the real chat server: what a turn knows about where the person sits.
test('a chat turn knows that its page stands on another computer or a phone; this computer keeps its way', async () => {
  const end = new AbortController(), seen: unknown[] = [];
  let accept!: AcpConnectionHandler;
  await new Promise<void>((ready) => { void runAcpServer({ shutdownSignal: end.signal,
    transportFactory: async (onPeer) => { accept = onPeer; ready(); return { kind: 'in-process', address: 'test://elsewhere', close: async () => {} }; },
    runTurn: async (turn) => { seen.push(turn.elsewhere ?? false); await turn.push('done'); } }); });
  const bridge = createWsBridge({ hostname: '127.0.0.1', port: 45123, acpOnConnection: accept, acpAudienceForUpgrade: () => 'operator', trace: () => {},
    verifyLocalDesktop: (req) => req.headers.has('x-test-own-app'),
    wsAuthVerifier: { verify: (offer: { token?: string }) => ({ ok: true, ...(offer.token === 'phone' ? { phone: { id: 'p1' } } : {}) }) } as never });
  const ask = async (headers: Record<string, string>, peer = '127.0.0.1'): Promise<void> => {
    let data: unknown;
    bridge.tryUpgrade(new Request('http://127.0.0.1:45123/v1/acp', { headers: { upgrade: 'websocket', host: '127.0.0.1:45123', authorization: 'Bearer page', ...headers } }),
      { requestIP: () => (peer ? { address: peer } : null) as never, upgrade: (_req, o) => { data = o?.data; return true; } });
    let out!: ReadableStreamDefaultController<Uint8Array>;
    const readable = new ReadableStream<Uint8Array>({ start(c) { out = c; } });
    const socket = { data, send: (chunk: string | Uint8Array) => out.enqueue(typeof chunk === 'string' ? new TextEncoder().encode(chunk) : chunk), close: () => {} };
    bridge.websocket.open!(socket);
    const client = acp.client({ name: 'page' }).onNotification(acp.methods.client.session.update, () => {})
      .connect(acp.ndJsonStream(new WritableStream<Uint8Array>({ write(chunk) { bridge.websocket.message!(socket, chunk); } }), readable));
    await client.agent.request(acp.methods.agent.initialize, { protocolVersion: 1, clientCapabilities: {} });
    const { sessionId } = await client.agent.request(acp.methods.agent.session.new, { cwd: tmpdir(), mcpServers: [] });
    await client.agent.request(acp.methods.agent.session.prompt, { sessionId, prompt: [{ type: 'text', text: 'open a terminal' }] });
    bridge.websocket.close!(socket, 1000, '');
  };
  try {
    await ask({ 'x-test-own-app': '1' });                                            // the app's own window on this computer
    await ask({});                                                                   // a browser on this computer
    await ask({ 'x-forwarded-for': '100.64.0.7', 'tailscale-user-login': 'a@b.c' }); // the main server's page on another computer
    await ask({ host: '127.0.0.1:51877' });                                          // a server's page over ssh: the other end of the way has another port
    await ask({ host: 'somebody.example.app' }, '');                                 // through the relay: no address, only the outside name
    await ask({}, '192.168.0.9');                                                    // another computer, straight
    await ask({ 'x-forwarded-for': '100.64.0.8', authorization: 'Bearer phone' });   // the person's phone with its own key
    expect(seen).toEqual([false, false, true, true, true, true, true]);
  } finally { end.abort(); }
});
