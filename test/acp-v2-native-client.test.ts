// ACP-V2-NATIVE (내부 문서 `ACP-PARITY` §1) · ACP-SDK-2X — the shared ACP client speaks v2
// through the SDK 2.x v2 app API and keeps one v1-shaped contract for every consumer.
//   1. the v2 value shaper alone, on values captured from @agentclientprotocol/claude-agent-acp 0.114.0 (12-03);
//   2. the link (openAcpLink) against in-memory scripted peers — one initialize on the wire, the version's
//      SDK app, prompt ack + idle, steering, cancel, auth status, config options, MCP typing, v1 fallback;
//   3. AcpAgent against the fake ACP server (test/fixtures/fake-acp-shape-server.ts) — v2 peer, v1 peer,
//      and a v1 peer that refuses the v2 offer — gives the same prompt result and updates;
//   4. opt-in (ELN_ACP_V2_LIVE=1): initialize + session/new against the real bundled 0.114.0 adapter.
import { describe, expect, test } from 'bun:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AnyMessage, SessionUpdate, Stream } from '@agentclientprotocol/sdk';
import { AcpAgent } from '../src/acp/client';
import { ACP_BACKENDS, type AcpBackendSpec } from '../src/acp/backend-registry';
import { openAcpLink, type AcpLink, type AcpLinkHost } from '../src/acp/acp-client-link';
import { AcpV2UpdateShaper, v1InitializeResult, v1PermissionParams, v2ClientCapabilities, v2McpServers } from '../src/acp/acp-v2-shapes';
import { AcpProtocolVersionError } from '../src/acp/capabilities';

const SID = 'e9d09893-5e05-49ad-abdd-7e21e0646904';
type Rec = Record<string, unknown>;

describe('AcpV2UpdateShaper — values captured from claude-agent-acp 0.114.0', () => {
  test('the first tool_call_update announces the call as tool_call; content chunks append', () => {
    const shaper = new AcpV2UpdateShaper();
    expect(shaper.shape(SID, { sessionUpdate: 'tool_call_update', toolCallId: 't1', name: 'mcp__elanous__search', status: 'in_progress' }))
      .toEqual([{ sessionUpdate: 'tool_call', toolCallId: 't1', name: 'mcp__elanous__search', title: 'mcp__elanous__search', status: 'in_progress' }]);
    expect(shaper.shape(SID, { sessionUpdate: 'tool_call_update', toolCallId: 't1', status: 'completed' }))
      .toEqual([{ sessionUpdate: 'tool_call_update', toolCallId: 't1', status: 'completed' }]);
    expect(shaper.shape(SID, { sessionUpdate: 'tool_call_content_chunk', toolCallId: 't1', content: { type: 'content', content: { type: 'text', text: 'hit' } } }))
      .toEqual([{ sessionUpdate: 'tool_call_update', toolCallId: 't1', content: [{ type: 'content', content: { type: 'text', text: 'hit' } }] }]);
  });

  test('a whole agent_message after its chunks is not repeated; one with no chunks streams as chunks', () => {
    const shaper = new AcpV2UpdateShaper();
    expect(shaper.shape(SID, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '2' }, messageId: 'msg_011' }))
      .toEqual([{ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '2' }, messageId: 'msg_011' }]);
    expect(shaper.shape(SID, { sessionUpdate: 'agent_message', messageId: 'msg_011', content: [{ type: 'text', text: '2' }] })).toEqual([]);
    expect(shaper.shape(SID, { sessionUpdate: 'agent_message', messageId: 'm9', content: [{ type: 'text', text: 'one' }, { type: 'text', text: 'two' }] })).toEqual([
      { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'one' }, messageId: 'm9' },
      { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'two' }, messageId: 'm9' },
    ]);
  });

  test('our own prompt echo and terminal updates are dropped; config options gain the v1 id', () => {
    const shaper = new AcpV2UpdateShaper();
    expect(shaper.shape(SID, { sessionUpdate: 'user_message', messageId: 'cda7f042', content: [{ type: 'text', text: 'What is 1+1?' }] })).toEqual([]);
    expect(shaper.shape(SID, { sessionUpdate: 'terminal_output_chunk', terminalId: 'x', data: 'ls' })).toEqual([]);
    const effort = { name: 'Effort', category: 'thought_level', type: 'select', currentValue: 'default', options: [{ value: 'high', name: 'High' }], configId: 'effort' };
    expect(shaper.shape(SID, { sessionUpdate: 'config_option_update', configOptions: [effort] }))
      .toEqual([{ sessionUpdate: 'config_option_update', configOptions: [{ id: 'effort', ...effort }] }]);
  });
});

describe('v2 value helpers', () => {
  test('initialize answer → v1 capabilities (steering marker, session baseline, fork, http MCP)', () => {
    const result = v1InitializeResult({ protocolVersion: 2, info: { name: 'claude', version: '0.114.0' }, capabilities: { session: { prompt: { image: {}, embeddedContext: {} }, mcp: { stdio: {}, http: {} }, fork: {} }, auth: { status: {} } } });
    expect(result.agentInfo).toEqual({ name: 'claude', version: '0.114.0' });
    expect(result.agentCapabilities).toEqual({
      loadSession: false,
      promptCapabilities: { image: true, audio: false, embeddedContext: true },
      mcpCapabilities: { http: true, sse: false },
      sessionCapabilities: { list: {}, resume: {}, close: {}, fork: {} },
      auth: { status: {} },
      _meta: { steering: { supported: true, via: 'session/prompt' } },
    });
    expect(result._meta).toEqual({ steering: { supported: true, via: 'session/prompt' } });
  });

  test('permission subject → v1 toolCall; client capabilities → v2; bare MCP command → stdio', () => {
    expect(v1PermissionParams({ sessionId: 's', title: 'Run ls', subject: { type: 'command', command: 'ls', cwd: '/tmp' }, options: [] }).toolCall)
      .toEqual({ toolCallId: 'permission-Run ls', title: 'Run ls', kind: 'execute', rawInput: { command: 'ls', cwd: '/tmp' } });
    expect(v1PermissionParams({ sessionId: 's', title: 'Edit a.ts', subject: { type: 'tool_call', toolCall: { toolCallId: 'c1', title: 'Edit' } }, options: [] }).toolCall)
      .toEqual({ toolCallId: 'c1', title: 'Edit' });
    expect(v2ClientCapabilities({ fs: { readTextFile: true }, terminal: true, auth: { terminal: true } })).toEqual({ auth: { terminal: {} } });
    expect(v2McpServers([{ name: 'elanous', command: 'bun', args: ['relay.ts'], env: [] }, { type: 'http', name: 'h', url: 'http://127.0.0.1:1/mcp', headers: [] }]))
      .toEqual([{ type: 'stdio', name: 'elanous', command: 'bun', args: ['relay.ts'], env: [] }, { type: 'http', name: 'h', url: 'http://127.0.0.1:1/mcp', headers: [] }]);
  });
});

// ── in-memory scripted peer ─────────────────────────────────────────────────────────────────────
type Peer = { seen: Rec[]; send: (frame: Rec) => void; reply: (id: unknown, result: Rec) => void; fail: (id: unknown, code: number, message: string) => void; update: (update: Rec) => void };

/** A message pipe whose far end is a scripted peer (`onFrame` sees every frame the client writes). */
function pipe(onFrame: (frame: Rec, peer: Peer) => void): Stream {
  const toPeer = new TransformStream<AnyMessage, AnyMessage>();
  const toClient = new TransformStream<AnyMessage, AnyMessage>();
  const writer = toClient.writable.getWriter();
  const peer: Peer = {
    seen: [],
    send: (frame) => { void writer.write(frame as AnyMessage); },
    reply: (id, result) => peer.send({ jsonrpc: '2.0', id, result }),
    fail: (id, code, message) => peer.send({ jsonrpc: '2.0', id, error: { code, message } }),
    update: (update) => peer.send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: SID, update } }),
  };
  void (async () => {
    const reader = toPeer.readable.getReader();
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return;
      peer.seen.push(value as Rec);
      onFrame(value as Rec, peer);
    }
  })();
  return { writable: toPeer.writable, readable: toClient.readable };
}

const V2_INIT = { protocolVersion: 2, info: { name: 'fake-v2', version: '1.0.0' }, capabilities: { session: { prompt: { image: {} }, mcp: { stdio: {}, http: {} }, fork: {} }, auth: { status: {} } }, authMethods: [] };
const V1_INIT = { protocolVersion: 1, agentInfo: { name: 'fake-v1', version: '1.5.22' }, agentCapabilities: { loadSession: true }, authMethods: [] };

type TestHost = AcpLinkHost & { updates: SessionUpdate[]; auth: string[]; permissions: Rec[] };
function host(): TestHost {
  const h: TestHost = {
    updates: [], auth: [], permissions: [],
    sessionUpdate: (_sid, u) => { h.updates.push(u); },
    requestPermission: async (p) => { h.permissions.push(p as unknown as Rec); return { outcome: { outcome: 'selected', optionId: 'allow' } }; },
    extNotification: () => {},
    authState: (s) => { h.auth.push(s); },
  };
  return h;
}

async function open(stream: Stream, h: AcpLinkHost, versions: number[] = [2, 1]): Promise<AcpLink> {
  return openAcpLink(stream, { versions, clientInfo: { name: 'elanous', version: '0.0.0-test' }, clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false }, host: h, backendId: 'fake' });
}

const initializes = (frames: Rec[]): Rec[] => frames.filter((f) => f.method === 'initialize');

describe('openAcpLink — v2 peer through the SDK v2 app', () => {
  test('the prompt resolves at idle with stop reason + usage; a stale idle before running is ignored', async () => {
    const h = host();
    const stream = pipe((f, p) => {
      if (f.method === 'initialize') p.reply(f.id, V2_INIT);
      if (f.method === 'session/new') p.reply(f.id, { sessionId: SID });
      if (f.method === 'session/prompt') {
        p.update({ sessionUpdate: 'state_update', state: 'idle', stopReason: 'end_turn' });
        p.reply(f.id, { messageId: 'u1' });
        p.update({ sessionUpdate: 'state_update', state: 'running' });
        p.update({ sessionUpdate: 'tool_call_update', toolCallId: 't1', title: 'Read', status: 'in_progress' });
        p.update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'hi' }, messageId: 'm1' });
        p.update({ sessionUpdate: 'state_update', state: 'idle', stopReason: 'max_tokens', usage: { inputTokens: 5, outputTokens: 7, totalTokens: 12 } });
      }
    });
    const link = await open(stream, h);
    expect(link.version).toBe(2);
    expect(link.initialize.agentInfo).toEqual({ name: 'fake-v2', version: '1.0.0' });
    const sid = (await link.newSession({ cwd: '/tmp', mcpServers: [] })).sessionId;
    const out = await link.prompt({ sessionId: sid, prompt: [{ type: 'text', text: 'x' }] });
    expect(out as unknown).toEqual({ stopReason: 'max_tokens', usage: { inputTokens: 5, outputTokens: 7, totalTokens: 12 } });
    expect(h.updates.map((u) => u.sessionUpdate as string)).toEqual(['tool_call', 'agent_message_chunk']);
    link.close();
  });

  test('wire: one initialize carries info/capabilities and the v1 spellings; MCP entries and config values are typed', async () => {
    const frames: Rec[] = [];
    const stream = pipe((f, p) => {
      frames.push(f);
      if (f.method === 'initialize') p.reply(f.id, V2_INIT);
      if (f.method === 'session/new') p.reply(f.id, { sessionId: SID, configOptions: [{ configId: 'model', name: 'Model', type: 'select', currentValue: 'opus', options: [{ value: 'opus', name: 'Opus' }] }] });
      if (f.method === 'session/set_config_option') p.reply(f.id, { configOptions: [] });
    });
    const link = await open(stream, host());
    const created = await link.newSession({ cwd: '/tmp', mcpServers: [{ name: 'elanous', command: '/usr/bin/bun', args: [], env: [] }] });
    expect((created.configOptions as unknown as Rec[])[0]!.id).toBe('model');
    await link.setConfigOption(SID, 'model', 'opus');
    expect(initializes(frames)).toHaveLength(1);
    const init = initializes(frames)[0]!.params as Rec;
    expect(init.protocolVersion).toBe(2);
    expect(init.info).toEqual({ name: 'elanous', version: '0.0.0-test' });
    expect(init.clientInfo).toEqual({ name: 'elanous', version: '0.0.0-test' });
    expect(init.capabilities).toEqual({});
    const newParams = frames.find((f) => f.method === 'session/new')!.params as { mcpServers: Rec[] };
    expect(newParams.mcpServers[0]!.type).toBe('stdio');
    expect(frames.find((f) => f.method === 'session/set_config_option')!.params).toEqual({ sessionId: SID, configId: 'model', type: 'id', value: 'opus' });
    link.close();
  });

  test('steering: with no running turn it is answered locally; during a turn it is a v2 prompt into it', async () => {
    let releaseTurn: (() => void) | null = null;
    const frames: Rec[] = [];
    const stream = pipe((f, p) => {
      frames.push(f);
      if (f.method === 'initialize') p.reply(f.id, V2_INIT);
      if (f.method === 'session/prompt') {
        const steer = frames.filter((x) => x.method === 'session/prompt').length === 2;
        p.reply(f.id, { messageId: steer ? 'steer-1' : 'u1' });
        if (!steer) {
          p.update({ sessionUpdate: 'state_update', state: 'running' });
          releaseTurn = () => p.update({ sessionUpdate: 'state_update', state: 'idle', stopReason: 'end_turn' });
        }
      }
    });
    const link = await open(stream, host());
    expect(await link.request('_session/steering', { sessionId: SID, prompt: [{ type: 'text', text: 'also 3' }] })).toEqual({ outcome: 'not-running' });
    expect(frames.filter((f) => f.method === 'session/prompt')).toHaveLength(0);
    const turn = link.prompt({ sessionId: SID, prompt: [{ type: 'text', text: 'go' }] });
    while (!releaseTurn) await Bun.sleep(1);
    const steered = await link.request('_session/steering', { sessionId: SID, prompt: [{ type: 'text', text: 'also 3' }], _meta: { steering: { idleBehavior: 'promptRequired' } } });
    expect(steered).toEqual({ outcome: 'injected', messageId: 'steer-1' });
    expect(frames.filter((f) => f.method === 'session/prompt')[1]!.params).toEqual({ sessionId: SID, prompt: [{ type: 'text', text: 'also 3' }], _meta: { steering: { idleBehavior: 'promptRequired' } } });
    (releaseTurn as unknown as () => void)();
    expect((await turn).stopReason).toBe('end_turn');
    link.close();
  });

  test('a prompt cancelled before insertion (-32800) resolves cancelled; auth status and permissions arrive v1-shaped', async () => {
    const h = host();
    const stream = pipe((f, p) => {
      if (f.method === 'initialize') {
        p.reply(f.id, V2_INIT);
        p.send({ jsonrpc: '2.0', method: 'auth/status_update', params: { state: 'unauthenticated', accounts: [] } });
      }
      if (f.method === 'session/prompt') {
        p.send({ jsonrpc: '2.0', id: 'perm-1', method: 'session/request_permission', params: { sessionId: SID, title: 'Run ls', subject: { type: 'command', command: 'ls', cwd: '/tmp' }, options: [{ optionId: 'allow', name: 'Allow', kind: 'allow_once' }] } });
      }
      if (f.id === 'perm-1' && f.method === undefined) p.fail(p.seen.find((x) => x.method === 'session/prompt')!.id, -32800, 'Request cancelled');
    });
    const link = await open(stream, h);
    const out = await link.prompt({ sessionId: SID, prompt: [{ type: 'text', text: 'x' }] });
    expect(out).toEqual({ stopReason: 'cancelled' });
    expect(link.authState).toBe('unauthenticated');
    expect(h.auth).toEqual(['unauthenticated']);
    expect(h.permissions[0]!.toolCall).toEqual({ toolCallId: 'permission-Run ls', title: 'Run ls', kind: 'execute', rawInput: { command: 'ls', cwd: '/tmp' } });
    link.close();
  });

  test('a turn whose connection closes before idle rejects instead of hanging', async () => {
    let stream: Stream | null = null;
    stream = pipe((f, p) => {
      if (f.method === 'initialize') p.reply(f.id, V2_INIT);
      if (f.method === 'session/prompt') { p.reply(f.id, { messageId: 'u1' }); p.update({ sessionUpdate: 'state_update', state: 'running' }); }
    });
    const link = await open(stream, host());
    const turn = link.prompt({ sessionId: SID, prompt: [{ type: 'text', text: 'x' }] });
    await Bun.sleep(5);
    link.close();
    await expect(turn).rejects.toThrow('ACP connection closed');
  });
});

describe('openAcpLink — v1 fallback (negotiation as data)', () => {
  test('a v1 answer to the v2 offer opens the v1 app with the same single handshake', async () => {
    const frames: Rec[] = [];
    const stream = pipe((f, p) => {
      frames.push(f);
      if (f.method === 'initialize') p.reply(f.id, V1_INIT);
      if (f.method === 'session/prompt') {
        p.update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'ok' } });
        p.reply(f.id, { stopReason: 'end_turn', usage: { inputTokens: 1, outputTokens: 2, totalTokens: 3 } });
      }
    });
    const h = host();
    const link = await open(stream, h);
    expect(link.version).toBe(1);
    expect(link.initialize.agentCapabilities).toEqual({ loadSession: true });
    const out = await link.prompt({ sessionId: SID, prompt: [{ type: 'text', text: 'x' }] });
    expect(out as unknown).toEqual({ stopReason: 'end_turn', usage: { inputTokens: 1, outputTokens: 2, totalTokens: 3 } });
    expect(h.updates.map((u) => u.sessionUpdate as string)).toEqual(['agent_message_chunk']);
    expect(initializes(frames)).toHaveLength(1);
    link.close();
  });

  test('a peer that refuses the v2 offer (-32602) is asked again offering 1 on the same stream', async () => {
    const frames: Rec[] = [];
    const stream = pipe((f, p) => {
      frames.push(f);
      if (f.method !== 'initialize') return;
      if ((f.params as Rec).protocolVersion === 2) p.fail(f.id, -32602, 'Unsupported protocolVersion 2');
      else p.reply(f.id, V1_INIT);
    });
    const link = await open(stream, host());
    expect(link.version).toBe(1);
    expect(initializes(frames).map((f) => (f.params as Rec).protocolVersion)).toEqual([2, 1]);
    link.close();
  });

  test('a version outside the offer fails loudly', async () => {
    const stream = pipe((f, p) => { if (f.method === 'initialize') p.reply(f.id, { ...V2_INIT, protocolVersion: 3 }); });
    await expect(open(stream, host())).rejects.toBeInstanceOf(AcpProtocolVersionError);
  });

  test('a v1-only spec offers 1 without the v2 spellings', async () => {
    const frames: Rec[] = [];
    const stream = pipe((f, p) => { frames.push(f); if (f.method === 'initialize') p.reply(f.id, V1_INIT); });
    const link = await open(stream, host(), [1]);
    const init = initializes(frames)[0]!.params as Rec;
    expect(init.protocolVersion).toBe(1);
    expect(init.info).toBeUndefined();
    link.close();
  });
});

const SHAPE_SERVER: AcpBackendSpec = {
  id: 'fake-acp-shape', label: 'fake ACP shape server (test only)', command: 'bun',
  args: [join(import.meta.dir, 'fixtures', 'fake-acp-shape-server.ts')], npmPackage: '', npmVersion: '', transport: 'acp',
  protocolVersions: [2, 1],
};

async function agentTurn(env: Record<string, string>) {
  const agent = new AcpAgent({ backendId: 'fake-acp-shape', backendSpec: SHAPE_SERVER, cwd: process.cwd(), env: { ...process.env as Record<string, string>, ...env }, log: () => {} });
  try {
    await agent.start();
    const sessionId = await agent.newSession();
    const kinds: string[] = [];
    const text: string[] = [];
    const result = await agent.prompt(sessionId, [{ type: 'text', text: 'Summarise the README first line' }], (u) => {
      kinds.push(u.sessionUpdate);
      if (u.sessionUpdate === 'agent_message_chunk' && u.content.type === 'text') text.push(u.content.text);
    });
    return { result, kinds, text: text.join(''), version: agent.negotiatedProtocolVersion };
  } finally {
    await agent.stop();
  }
}

const SAME_TURN = {
  result: { stopReason: 'end_turn', usage: { inputTokens: 1200, outputTokens: 34, totalTokens: 1234 } },
  text: 'The README opens with the brand mark.',
};

describe('AcpAgent — one contract on both protocol versions (fake ACP server)', () => {
  test('v2 peer: negotiated 2 · prompt resolves at idle with stop reason + usage · v1-shaped updates', async () => {
    const turn = await agentTurn({ ACP_FAKE_SHAPE: 'v2' });
    expect(turn.version).toBe(2);
    expect(turn.result as unknown).toEqual({ ...SAME_TURN.result, usage: SAME_TURN.result.usage });
    expect(turn.text).toBe(SAME_TURN.text);
    expect(turn.kinds).toEqual(['agent_thought_chunk', 'tool_call', 'tool_call_update', 'plan_update', 'agent_message_chunk', 'agent_message_chunk', 'usage_update']);
  });

  test('v1 peer: negotiated 1 · same result and text', async () => {
    const turn = await agentTurn({ ACP_FAKE_SHAPE: 'v1' });
    expect(turn.version).toBe(1);
    expect(turn.result as unknown).toEqual(SAME_TURN.result);
    expect(turn.text).toBe(SAME_TURN.text);
    expect(turn.kinds).toEqual(['agent_thought_chunk', 'tool_call', 'tool_call_update', 'plan', 'agent_message_chunk', 'agent_message_chunk', 'usage_update']);
  });

  test('a v1 peer that refuses the v2 offer: the client reconnects offering 1 · same result', async () => {
    const turn = await agentTurn({ ACP_FAKE_SHAPE: 'v1', ACP_FAKE_REFUSE_V2: '1' });
    expect(turn.version).toBe(1);
    expect(turn.result as unknown).toEqual(SAME_TURN.result);
    expect(turn.text).toBe(SAME_TURN.text);
  });
});

// Opt-in: the real bundled adapter (needs a Claude Code login on this machine; no prompt is sent, so no usage).
describe.skipIf(process.env.ELN_ACP_V2_LIVE !== '1')('claude-agent-acp 0.114.0 — real v2 handshake (ELN_ACP_V2_LIVE=1)', () => {
  test('initialize negotiates 2 and session/new opens a session with a model selector', async () => {
    const agent = new AcpAgent({ backendId: 'claude', cwd: mkdtempSync(join(tmpdir(), 'acp-v2-live-')), log: () => {} });
    try {
      await agent.start();
      expect(agent.negotiatedProtocolVersion).toBe(2);
      expect(agent.getCapabilities()?.session.fork).toBe(true);
      expect(agent.getCapabilities()?.mcp.http).toBe(true);
      const sessionId = await agent.newSession({ disableBuiltInTools: true, claudeCode: { options: { strictMcpConfig: true, mcpServers: {}, persistSession: false } } });
      expect(typeof sessionId).toBe('string');
      expect((agent.getSessionModels(sessionId)?.availableModels.length ?? 0) > 0).toBe(true);
      expect(ACP_BACKENDS.claude!.npmVersion).toBe('0.114.0');
    } finally {
      await agent.stop();
    }
  }, 60_000);
});
