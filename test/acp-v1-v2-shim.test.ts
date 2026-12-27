// ACP-V1-PEER-V2-SHIM — a v1-only peer (agy 1.5.22) seen through the same v2 surface as a v2 peer.
// Scripted in-memory peers (no subprocess) for each item, the v2 bypass, and one AcpAgent run
// against the fake ACP server with a vendor sign-in check.
import { describe, expect, test } from 'bun:test';
import { join } from 'node:path';
import type { AnyMessage, SessionUpdate, Stream } from '@agentclientprotocol/sdk';
import { openAcpLink, type AcpLink, type AcpLinkHost } from '../src/acp/acp-client-link';
import type { AcpTurnState } from '../src/acp/acp-v1-v2-shim';
import type { AcpAuthState } from '../src/acp/acp-v2-shapes';
import { AcpAgent } from '../src/acp/client';
import type { AcpBackendSpec } from '../src/acp/backend-registry';

const SID = 'agy-session-1';
type Rec = Record<string, unknown>;
type Peer = { send: (frame: Rec) => void; reply: (id: unknown, result: Rec) => void; update: (update: Rec) => void };

function pipe(onFrame: (frame: Rec, peer: Peer) => void): Stream {
  const toPeer = new TransformStream<AnyMessage, AnyMessage>();
  const toClient = new TransformStream<AnyMessage, AnyMessage>();
  const writer = toClient.writable.getWriter();
  const peer: Peer = {
    send: (frame) => { void writer.write(frame as AnyMessage); },
    reply: (id, result) => peer.send({ jsonrpc: '2.0', id, result }),
    update: (update) => peer.send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: SID, update } }),
  };
  void (async () => {
    const reader = toPeer.readable.getReader();
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return;
      onFrame(value as Rec, peer);
    }
  })();
  return { writable: toPeer.writable, readable: toClient.readable };
}

// agy 1.5.22's shapes (captured 12-03): v1 initialize, legacy `models` on session/new.
const AGY_INIT = { protocolVersion: 1, agentInfo: { name: 'Antigravity ACP Server', version: '1.5.22' }, agentCapabilities: { loadSession: true }, authMethods: [] };
const AGY_MODELS = {
  currentModelId: 'gemini-4-neon-medium',
  availableModels: [
    { modelId: 'gemini-4-neon-low', name: 'Gemini 4 Neon (Low)' },
    { modelId: 'gemini-4-neon-medium', name: 'Gemini 4 Neon (Medium)' },
    { modelId: 'gemini-4-neon-high', name: 'Gemini 4 Neon (High)' },
    { modelId: 'gemini-4-neon-xhigh', name: 'Gemini 4 Neon (XHigh)' },
    { modelId: 'gemini-4-carbon-low', name: 'Gemini 4 Carbon (Low)' },
    { modelId: 'gemini-4-carbon-high', name: 'Gemini 4 Carbon (High)' },
  ],
};
const V2_INIT = { protocolVersion: 2, info: { name: 'claude', version: '0.114.0' }, capabilities: { session: { fork: {} } }, authMethods: [] };

type TestHost = AcpLinkHost & { updates: SessionUpdate[]; auth: AcpAuthState[]; states: AcpTurnState[] };
function host(): TestHost {
  const h: TestHost = {
    updates: [], auth: [], states: [],
    sessionUpdate: (_sid, u) => { h.updates.push(u); },
    requestPermission: async () => ({ outcome: { outcome: 'selected', optionId: 'allow' } }),
    extNotification: () => {},
    authState: (s) => { h.auth.push(s); },
    turnState: (_sid, s) => { h.states.push(s); },
  };
  return h;
}

async function open(stream: Stream, h: AcpLinkHost, authProbe?: () => Promise<AcpAuthState>, authRecheckMs?: number): Promise<AcpLink> {
  return openAcpLink(stream, {
    versions: [2, 1], clientInfo: { name: 'elanous', version: '0.0.0-test' },
    clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
    host: h, backendId: 'agy',
    shim: { effortSuffixes: ['low', 'medium', 'high', 'xhigh'], ...(authProbe ? { authProbe } : {}), ...(authRecheckMs !== undefined ? { authRecheckMs } : {}) },
  });
}

/** A v1 agy-like peer; `onPrompt` scripts each session/prompt (default: one chunk, end_turn, usage). */
function agyPeer(frames: Rec[], onPrompt?: (f: Rec, p: Peer, n: number) => void): Stream {
  let prompts = 0;
  return pipe((f, p) => {
    frames.push(f);
    if (f.method === 'initialize') p.reply(f.id, AGY_INIT);
    if (f.method === 'session/new') p.reply(f.id, { sessionId: SID, models: AGY_MODELS });
    if (f.method === 'session/set_model') p.reply(f.id, {});
    if (f.method === 'session/prompt') {
      prompts++;
      if (onPrompt) onPrompt(f, p, prompts);
      else {
        p.update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'ok' } });
        p.reply(f.id, { stopReason: 'end_turn', usage: { inputTokens: 10, outputTokens: 2, totalTokens: 12 } });
      }
    }
  });
}

const prompts = (frames: Rec[]): Rec[] => frames.filter((f) => f.method === 'session/prompt').map((f) => f.params as Rec);
const tick = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 2));

describe('v1 peer through the shim — turn state, cancel', () => {
  test('running → idle with the stop reason and usage; requires_action while a permission is open', async () => {
    const h = host();
    const frames: Rec[] = [];
    const stream = agyPeer(frames, (f, p) => {
      p.send({ jsonrpc: '2.0', id: 'perm-1', method: 'session/request_permission', params: { sessionId: SID, toolCall: { toolCallId: 't1', title: 'Run ls' }, options: [{ optionId: 'allow', name: 'Allow', kind: 'allow_once' }] } });
      setTimeout(() => p.reply(f.id, { stopReason: 'end_turn', usage: { inputTokens: 3, outputTokens: 4, totalTokens: 7 } }), 5);
    });
    const link = await open(stream, h);
    expect(link.version).toBe(1);
    const out = await link.prompt({ sessionId: SID, prompt: [{ type: 'text', text: 'x' }] });
    expect(out as unknown).toEqual({ stopReason: 'end_turn', usage: { inputTokens: 3, outputTokens: 4, totalTokens: 7 } });
    expect(h.states).toEqual([
      { state: 'running' },
      { state: 'requires_action' },
      { state: 'running' },
      { state: 'idle', stopReason: 'end_turn', usage: { inputTokens: 3, outputTokens: 4, totalTokens: 7 } },
    ]);
    link.close();
  });

  test('cancel is the v1 session/cancel and the turn ends cancelled', async () => {
    const h = host();
    const frames: Rec[] = [];
    let pending: { id: unknown; p: Peer } | null = null;
    const stream = pipe((f, p) => {
      frames.push(f);
      if (f.method === 'initialize') p.reply(f.id, AGY_INIT);
      if (f.method === 'session/prompt') pending = { id: f.id, p };
      if (f.method === 'session/cancel' && pending) pending.p.reply(pending.id, { stopReason: 'cancelled' });
    });
    const link = await open(stream, h);
    const turn = link.prompt({ sessionId: SID, prompt: [{ type: 'text', text: 'long' }] });
    while (!pending) await tick();
    await link.cancel(SID);
    expect((await turn).stopReason).toBe('cancelled');
    expect(frames.filter((f) => f.method === 'session/cancel').map((f) => f.params)).toEqual([{ sessionId: SID }]);
    expect(h.states.at(-1)).toEqual({ state: 'idle', stopReason: 'cancelled' });
    link.close();
  });
});

describe('v1 peer through the shim — auth status from the vendor check', () => {
  test('checked at open; re-checked after a failed prompt; reported on change only', async () => {
    const h = host();
    const answers: AcpAuthState[] = ['authenticated', 'unauthenticated'];
    let calls = 0;
    const probe = async (): Promise<AcpAuthState> => answers[Math.min(calls++, answers.length - 1)]!;
    const stream = pipe((f, p) => {
      if (f.method === 'initialize') p.reply(f.id, AGY_INIT);
      if (f.method === 'session/prompt') p.send({ jsonrpc: '2.0', id: f.id, error: { code: -32000, message: 'Authentication required' } });
    });
    const link = await open(stream, h, probe);
    while (h.auth.length < 1) await tick();
    expect(link.authState).toBe('authenticated');
    const failure = await link.prompt({ sessionId: SID, prompt: [{ type: 'text', text: 'x' }] }).then(() => null, (e: unknown) => e);
    expect((failure as { message?: string }).message).toContain('Authentication required');
    while (h.auth.length < 2) await tick();
    expect(h.auth).toEqual(['authenticated', 'unauthenticated']);
    expect(h.states.at(-1)).toEqual({ state: 'idle', stopReason: 'error' });
    link.close();
  });
});

describe('v1 peer through the shim — periodic re-check rides the turns (no timer)', () => {
  test('with a re-check period of 0 every prompt start re-runs the vendor check; without one only open does', async () => {
    let calls = 0;
    const probe = async (): Promise<AcpAuthState> => { calls++; return 'authenticated'; };
    const link = await open(agyPeer([]), host(), probe, 0);
    await link.prompt({ sessionId: SID, prompt: [{ type: 'text', text: 'a' }] });
    await link.prompt({ sessionId: SID, prompt: [{ type: 'text', text: 'b' }] });
    expect(calls).toBe(3);
    link.close();
    let quiet = 0;
    const link2 = await open(agyPeer([]), host(), async () => { quiet++; return 'authenticated'; });
    await link2.prompt({ sessionId: SID, prompt: [{ type: 'text', text: 'a' }] });
    expect(quiet).toBe(1);
    link2.close();
  });
});

describe('v1 peer through the shim — typed config options (model · effort)', () => {
  test('agy model ids become model + effort selects; a change is session/set_model with the concrete id', async () => {
    const frames: Rec[] = [];
    const link = await open(agyPeer(frames), host());
    const created = await link.newSession({ cwd: '/tmp', mcpServers: [] });
    const options = created.configOptions as unknown as Rec[];
    expect(options).toEqual([
      { id: 'model', configId: 'model', name: 'Model', category: 'model', type: 'select', currentValue: 'gemini-4-neon',
        options: [{ value: 'gemini-4-neon', name: 'Gemini 4 Neon' }, { value: 'gemini-4-carbon', name: 'Gemini 4 Carbon' }] },
      { id: 'effort', configId: 'effort', name: 'Effort', category: 'thought_level', type: 'select', currentValue: 'medium',
        options: [{ value: 'low', name: 'low' }, { value: 'medium', name: 'medium' }, { value: 'high', name: 'high' }, { value: 'xhigh', name: 'xhigh' }] },
    ]);
    const afterEffort = await link.setConfigOption(SID, 'effort', 'high');
    expect(frames.filter((f) => f.method === 'session/set_model').map((f) => f.params)).toEqual([{ sessionId: SID, modelId: 'gemini-4-neon-high' }]);
    expect((afterEffort.configOptions as unknown as Rec[])[1]!.currentValue).toBe('high');
    // carbon offers high: the effort is kept across a model change.
    const afterModel = await link.setConfigOption(SID, 'model', 'gemini-4-carbon');
    expect(frames.filter((f) => f.method === 'session/set_model').at(-1)!.params).toEqual({ sessionId: SID, modelId: 'gemini-4-carbon-high' });
    expect((afterModel.configOptions as unknown as Rec[]).map((o) => o.currentValue)).toEqual(['gemini-4-carbon', 'high']);
    await expect(link.setConfigOption(SID, 'effort', 'xhigh')).rejects.toThrow('unknown effort: xhigh');
    link.close();
  });
});

describe('v1 peer through the shim — native typed config options pass through', () => {
  test('a peer that sends configOptions itself keeps them and serves session/set_config_option', async () => {
    const frames: Rec[] = [];
    const native = [{ id: 'thought_level', name: 'Thinking', category: 'thought_level', type: 'select', currentValue: 'high', options: [{ value: 'low', name: 'Low' }, { value: 'high', name: 'High' }] }];
    const stream = pipe((f, p) => {
      frames.push(f);
      if (f.method === 'initialize') p.reply(f.id, AGY_INIT);
      if (f.method === 'session/new') p.reply(f.id, { sessionId: SID, models: AGY_MODELS, configOptions: native });
      if (f.method === 'session/set_config_option') p.reply(f.id, { configOptions: [{ ...native[0], currentValue: 'low' }] });
    });
    const link = await open(stream, host());
    expect((await link.newSession({ cwd: '/tmp', mcpServers: [] })).configOptions as unknown).toEqual(native);
    const after = await link.setConfigOption(SID, 'thought_level', 'low');
    expect((after.configOptions as unknown as Rec[])[0]!.currentValue).toBe('low');
    expect(frames.filter((f) => f.method === 'session/set_config_option').map((f) => f.params)).toEqual([{ sessionId: SID, configId: 'thought_level', value: 'low' }]);
    expect(frames.some((f) => f.method === 'session/set_model')).toBe(false);
    link.close();
  });
});

describe('v1 peer through the shim — steering policy behind the v2 steer API', () => {
  test('no running turn → not-running, nothing on the wire', async () => {
    const frames: Rec[] = [];
    const link = await open(agyPeer(frames), host());
    expect(await link.request('_session/steering', { sessionId: SID, prompt: [{ type: 'text', text: 'also' }] })).toEqual({ outcome: 'not-running' });
    expect(prompts(frames)).toHaveLength(0);
    link.close();
  });

  test('non-urgent: queued and sent as the next prompt of the same session at the turn boundary (no cancel)', async () => {
    const frames: Rec[] = [];
    let first: { id: unknown; p: Peer } | null = null;
    const stream = agyPeer(frames, (f, p, n) => {
      if (n === 1) { first = { id: f.id, p }; return; }
      p.update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'second' } });
      p.reply(f.id, { stopReason: 'end_turn', usage: { inputTokens: 5, outputTokens: 1, totalTokens: 6 } });
    });
    const h = host();
    const link = await open(stream, h);
    const turn = link.prompt({ sessionId: SID, prompt: [{ type: 'text', text: 'go' }] });
    while (!first) await tick();
    const steered = await link.request('_session/steering', { sessionId: SID, prompt: [{ type: 'text', text: 'also mention 3' }], _meta: { steering: { idleBehavior: 'promptRequired' } } });
    expect(steered.outcome).toBe('injected');
    expect(typeof steered.messageId).toBe('string');
    (first as unknown as { id: unknown; p: Peer }).p.reply((first as unknown as { id: unknown }).id, { stopReason: 'end_turn', usage: { inputTokens: 10, outputTokens: 2, totalTokens: 12 } });
    const out = await turn;
    expect(out as unknown).toEqual({ stopReason: 'end_turn', usage: { inputTokens: 15, outputTokens: 3, totalTokens: 18 } });
    expect(prompts(frames)).toEqual([
      { sessionId: SID, prompt: [{ type: 'text', text: 'go' }] },
      { sessionId: SID, prompt: [{ type: 'text', text: 'also mention 3' }] },
    ]);
    expect(frames.some((f) => f.method === 'session/cancel')).toBe(false);
    expect(h.states.filter((s) => s.state === 'idle')).toHaveLength(1);
    link.close();
  });

  test('urgent: the running prompt is cancelled and only the new message is sent in the same session', async () => {
    const frames: Rec[] = [];
    let running: { id: unknown; p: Peer } | null = null;
    const stream = pipe((f, p) => {
      frames.push(f);
      if (f.method === 'initialize') p.reply(f.id, AGY_INIT);
      if (f.method === 'session/prompt') {
        if (prompts(frames).length === 1) { running = { id: f.id, p }; return; }
        p.reply(f.id, { stopReason: 'end_turn', usage: { inputTokens: 4, outputTokens: 1, totalTokens: 5 } });
      }
      if (f.method === 'session/cancel' && running) running.p.reply(running.id, { stopReason: 'cancelled', usage: { inputTokens: 9, outputTokens: 0, totalTokens: 9 } });
    });
    const link = await open(stream, host());
    const turn = link.prompt({ sessionId: SID, prompt: [{ type: 'text', text: 'write a long essay' }] });
    while (!running) await tick();
    const steered = await link.request('_session/steering', { sessionId: SID, prompt: [{ type: 'text', text: 'stop — answer in one line' }], _meta: { steering: { urgency: 'urgent' } } });
    expect(steered.outcome).toBe('injected');
    const out = await turn;
    expect(out as unknown).toEqual({ stopReason: 'end_turn', usage: { inputTokens: 13, outputTokens: 1, totalTokens: 14 } });
    expect(frames.filter((f) => f.method === 'session/cancel').map((f) => f.params)).toEqual([{ sessionId: SID }]);
    expect(prompts(frames)).toEqual([
      { sessionId: SID, prompt: [{ type: 'text', text: 'write a long essay' }] },
      { sessionId: SID, prompt: [{ type: 'text', text: 'stop — answer in one line' }] },
    ]);
    link.close();
  });

  test('a caller cancel drops what was queued', async () => {
    const frames: Rec[] = [];
    let running: { id: unknown; p: Peer } | null = null;
    const stream = pipe((f, p) => {
      frames.push(f);
      if (f.method === 'initialize') p.reply(f.id, AGY_INIT);
      if (f.method === 'session/prompt') running = { id: f.id, p };
      if (f.method === 'session/cancel' && running) running.p.reply(running.id, { stopReason: 'cancelled' });
    });
    const link = await open(stream, host());
    const turn = link.prompt({ sessionId: SID, prompt: [{ type: 'text', text: 'go' }] });
    while (!running) await tick();
    await link.request('_session/steering', { sessionId: SID, prompt: [{ type: 'text', text: 'later' }] });
    await link.cancel(SID);
    expect((await turn).stopReason).toBe('cancelled');
    expect(prompts(frames)).toHaveLength(1);
    link.close();
  });
});

describe('shim capabilities · v2 bypass', () => {
  test('a v1 peer with its own steering extension keeps serving it (the shim fills only what is missing)', async () => {
    const frames: Rec[] = [];
    const stream = pipe((f, p) => {
      frames.push(f);
      if (f.method === 'initialize') p.reply(f.id, { ...AGY_INIT, _meta: { steering: { supported: true } } });
      if (f.method === '_session/steering') p.reply(f.id, { outcome: 'injected' });
    });
    const link = await open(stream, host());
    expect(await link.request('_session/steering', { sessionId: SID, prompt: [{ type: 'text', text: 'x' }] })).toEqual({ outcome: 'injected' });
    expect(frames.filter((f) => f.method === '_session/steering')).toHaveLength(1);
    link.close();
  });

  test('a v1 peer reports steering supported and fork unsupported (fork is not emulated)', async () => {
    const link = await open(agyPeer([]), host());
    expect((link.initialize._meta as Rec).steering).toEqual({ supported: true, via: 'elanous-v1-shim' });
    expect(link.initialize.agentCapabilities).toEqual({ loadSession: true });
    await expect(link.forkSession({ sessionId: SID, cwd: '/tmp', mcpServers: [] })).rejects.toThrow('session/fork is not supported');
    link.close();
  });

  test('a v2 peer is not shimmed: its own state_update drives turn state and its own steering marker stands', async () => {
    const h = host();
    let probed = 0;
    const stream = pipe((f, p) => {
      if (f.method === 'initialize') p.reply(f.id, V2_INIT);
      if (f.method === 'session/prompt') {
        p.reply(f.id, { messageId: 'u1' });
        p.update({ sessionUpdate: 'state_update', state: 'running' });
        p.update({ sessionUpdate: 'state_update', state: 'idle', stopReason: 'end_turn', usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 } });
      }
    });
    const link = await open(stream, h, async () => { probed++; return 'authenticated'; });
    expect(link.version).toBe(2);
    expect((link.initialize._meta as Rec).steering).toEqual({ supported: true, via: 'session/prompt' });
    const out = await link.prompt({ sessionId: SID, prompt: [{ type: 'text', text: 'x' }] });
    expect(out.stopReason).toBe('end_turn');
    expect(h.states).toEqual([{ state: 'running' }, { state: 'idle', stopReason: 'end_turn', usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 } }]);
    expect(probed).toBe(0);
    link.close();
  });
});

describe('AcpAgent with a v1 peer and a vendor sign-in check', () => {
  test('the signed-out answer of the vendor command becomes authState unauthenticated; turn state is observable', async () => {
    const spec: AcpBackendSpec = {
      id: 'fake-acp-shape', label: 'fake ACP shape server (test only)', command: 'bun',
      args: [join(import.meta.dir, 'fixtures', 'fake-acp-shape-server.ts')], npmPackage: '', npmVersion: '', transport: 'acp',
      protocolVersions: [2, 1],
      authStatus: { args: ['-e', 'console.error("Error: Please sign in to view account usage."); process.exit(1)'], signedOutPattern: 'sign in', probeMs: 45_000 },
    };
    const states: string[] = [];
    const agent = new AcpAgent({ backendId: 'fake-acp-shape', backendSpec: spec, cwd: process.cwd(), env: { ...process.env as Record<string, string>, ACP_FAKE_SHAPE: 'v1' }, log: () => {}, onTurnState: (_sid, s) => states.push(s.state) });
    try {
      await agent.start();
      expect(agent.negotiatedProtocolVersion).toBe(1);
      const sessionId = await agent.newSession();
      const result = await agent.prompt(sessionId, [{ type: 'text', text: 'hi' }], () => {});
      expect(result.stopReason).toBe('end_turn');
      expect(states).toEqual(['running', 'idle']);
      expect(agent.turnState(sessionId)).toEqual({ state: 'idle', stopReason: 'end_turn', usage: { inputTokens: 1200, outputTokens: 34, totalTokens: 1234 } });
      const deadline = Date.now() + 10_000;
      while (agent.authState === null && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 20));
      expect(agent.authState).toBe('unauthenticated');
    } finally {
      await agent.stop();
    }
  }, 20_000);
});

describe('v1 shim regression boundaries', () => {
  test('mixed urgent and nonurgent steering preserves arrival order through cancellation', async () => {
    const frames: Rec[] = [];
    let first: { id: unknown; p: Peer } | undefined;
    const link = await open(pipe((f, p) => {
      frames.push(f);
      if (f.method === 'initialize') p.reply(f.id, AGY_INIT);
      if (f.method === 'session/prompt') {
        if (!first) first = { id: f.id, p };
        else p.reply(f.id, { stopReason: 'end_turn' });
      }
    }), host());
    try {
      const turn = link.prompt({ sessionId: SID, prompt: [{ type: 'text', text: 'start' }] });
      while (!first) await tick();
      const steer = (text: string, urgent: boolean) => link.request('_session/steering', {
        sessionId: SID, prompt: [{ type: 'text', text }], ...(urgent ? { _meta: { steering: { urgency: 'urgent' } } } : {}),
      });
      await steer('queued-1', false);
      await steer('urgent-1', true);
      await steer('queued-2', false);
      await steer('urgent-2', true);
      first.p.reply(first.id, { stopReason: 'cancelled' });
      await turn;
      expect(prompts(frames)[1]).toEqual({ sessionId: SID, prompt: ['queued-1', 'urgent-1', 'queued-2', 'urgent-2'].map(text => ({ type: 'text', text })) });
      expect(frames.filter(f => f.method === 'session/cancel')).toHaveLength(1);
    } finally { link.close(); }
  });

  test('peer advertising steering supported false gets shim steering advertised and served', async () => {
    const frames: Rec[] = [];
    const link = await open(pipe((f, p) => {
      frames.push(f);
      if (f.method === 'initialize') p.reply(f.id, { ...AGY_INIT, _meta: { steering: { supported: false }, other: 'kept' } });
    }), host());
    try {
      expect(link.initialize._meta).toEqual({ steering: { supported: true, via: 'elanous-v1-shim' }, other: 'kept' });
      expect((await link.request('_session/steering', { sessionId: SID, prompt: [{ type: 'text', text: 'x' }] })).outcome).not.toBe('injected');
      expect(frames.some(f => f.method === '_session/steering')).toBe(false);
    } finally { link.close(); }
  });

  test('older parallel auth result cannot overwrite newer generation', async () => {
    const h = host();
    const resolvers: Array<(state: AcpAuthState) => void> = [];
    const link = await open(agyPeer([]), h, () => new Promise(resolve => resolvers.push(resolve)), 0);
    try {
      expect(resolvers).toHaveLength(1);
      await link.prompt({ sessionId: SID, prompt: [{ type: 'text', text: 'check' }] });
      expect(resolvers).toHaveLength(2);
      resolvers[1]!('authenticated');
      await tick();
      resolvers[0]!('unauthenticated');
      await tick();
      expect(link.authState).toBe('authenticated');
      expect(h.auth).toEqual(['authenticated']);
    } finally { link.close(); }
  });
});
