// ACP-LLM-PR2 — native MCP tools (A12), media parts (A13), conversation sessions (A14),
// steering and goal (A15) against the fake ACP server (test/fixtures/fake-acp-llm-server.ts).
// The fake plays agy 1.5.20 by default and claude-agent-acp 0.81.2 with FAKE_ACP_LLM_FLAVOR=claude;
// as an MCP client it really connects to the bridge (http) or spawns the stdio relay.
// Expectations are literals, not product constants.
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AcpBackendSpec } from '../src/acp/backend-registry';
import type { LLMMessage, LLMStreamEvent } from '../src/llm';
import { ACP_LLM_BACKENDS, buildSessionMeta, mcpToolMatcher, type AcpLlmBackendId } from '../src/llm/acp-llm/backends';
import { conversationKey, splitForContinuation } from '../src/llm/acp-llm/conversation';
import { acpLlmMcpBridge } from '../src/llm/acp-llm/mcp-bridge';
import { AcpLlmPool, defaultPoolPolicy, type AcpPoolPolicy, type PoolAgent } from '../src/llm/acp-llm/pool';
import { acpLlmCapabilities, acpLlmSteer, makeAcpLlmProvider, pickMcpTransport, type AcpCallMetrics } from '../src/llm/acp-llm/provider';
import { mapMessagesToAcpPrompt } from '../src/llm/acp-llm/prompt';
import { signalUrgentSteer } from '../src/session/urgent-steer';

const FAKE: AcpBackendSpec = {
  id: 'fake-acp-llm', label: 'fake ACP LLM server (test only)', command: 'bun',
  args: [join(import.meta.dir, 'fixtures', 'fake-acp-llm-server.ts')], npmPackage: '', npmVersion: '', transport: 'acp',
};
const GB = 1024 ** 3;
// 근거: fixture answers at once; these bound a hung scene only (ms).
const POLICY: AcpPoolPolicy = { ...defaultPoolPolicy(16 * GB), startProbeMs: 3_000, sessionOpenMs: 3_000 };

const pools: AcpLlmPool[] = [];
afterEach(async () => { await Promise.all(pools.splice(0).map((p) => p.dispose())); });

function setup(backend: AcpLlmBackendId, opts: { callShape?: 'agy-1.5.27'; claude?: boolean; state?: string; serverSuffix?: string; rejectMcp?: boolean; mcpFail?: 'http-read' | 'http-write' | 'stdio-read' | 'stdio-write'; policy?: Partial<AcpPoolPolicy>; readRssMb?: (pid: number) => Promise<number | null> } = {}) {
  const profile = { ...ACP_LLM_BACKENDS[backend], spec: async () => FAKE };
  const env: Record<string, string> = {};
  if (opts.claude) env.FAKE_ACP_LLM_FLAVOR = 'claude';
  if (opts.state) env.FAKE_ACP_LLM_STATE = opts.state;
  if (opts.serverSuffix) env.FAKE_ACP_LLM_SERVER_SUFFIX = opts.serverSuffix;
  if (opts.callShape) env.FAKE_ACP_LLM_MCP_CALL_SHAPE = opts.callShape;
  if (opts.rejectMcp) env.FAKE_ACP_LLM_REJECT_MCP = '1';
  if (opts.mcpFail) env.FAKE_ACP_LLM_MCP_FAIL = opts.mcpFail;
  if (opts.mcpFail?.startsWith('stdio')) env.FAKE_ACP_LLM_MCP_NO_HTTP = '1'; // the second try is the stdio relay
  const pool = new AcpLlmPool(profile, { policy: { ...POLICY, ...opts.policy }, env, readRssMb: opts.readRssMb ?? (async () => 100) });
  pools.push(pool);
  const metrics: AcpCallMetrics[] = [];
  const provider = makeAcpLlmProvider(backend, { pool, installed: () => true, onMetrics: (m) => metrics.push(m) });
  return { pool, provider, metrics };
}

async function collect(gen: AsyncGenerator<LLMStreamEvent>): Promise<LLMStreamEvent[]> {
  const events: LLMStreamEvent[] = [];
  for await (const e of gen) events.push(e);
  return events;
}
const textOf = (events: LLMStreamEvent[]): string => events.filter((e) => e.type === 'text').map((e) => (e as { delta: string }).delta).join('');
const user = (content: string): LLMMessage => ({ role: 'user', content });
type Call = { id: string; name: string; args: Record<string, unknown> };
const callsOf = (events: LLMStreamEvent[]): Call[] => events.filter((e) => e.type === 'tool_call') as unknown as Call[];

const TOOLS = [
  { name: 'get_weather', description: 'Weather for a city', parameters: { type: 'object', required: ['city'], properties: { city: { type: 'string' } } } },
  { name: 'get_time', description: 'Local time in a city', parameters: { type: 'object', required: ['city'], properties: { city: { type: 'string' } } } },
];

/** Run the graph's tool loop by hand: call → tool_call → result → call … until a final answer. */
async function toolLoop(provider: ReturnType<typeof setup>['provider'], model: string, results: Record<string, string>) {
  const messages: LLMMessage[] = [user('MARK:mcp weather and time in Seoul?')];
  const rounds: LLMStreamEvent[][] = [];
  for (let i = 0; i < 4; i++) {
    const events = await collect(provider.streamChat!(messages, { model, tools: TOOLS }));
    rounds.push(events);
    const calls = callsOf(events);
    if (!calls.length) break;
    messages.push({ role: 'assistant', content: calls.map((c) => ({ type: 'tool_use' as const, id: c.id, name: c.name, input: c.args })) });
    messages.push({ role: 'user', content: calls.map((c) => ({ type: 'tool_result' as const, tool_use_id: c.id, content: results[c.name]! })) });
  }
  return { rounds, messages };
}

describe('A12 native tools over MCP — two round trips, then the answer', () => {
  test('agy: http without being advertised · permission for our tools allowed · same process and session across the three calls', async () => {
    const { provider, metrics, pool } = setup('agy');
    const { rounds } = await toolLoop(provider, 'agy:gemini-4-neon-high', { get_weather: 'sunny 21C', get_time: '09:00' });
    expect(rounds.map((r) => callsOf(r).map((c) => [c.name, c.args]))).toEqual([[['get_weather', { city: 'Seoul' }]], [['get_time', { city: 'Seoul' }]], []]);
    expect(rounds.map((r) => r.at(-1))).toEqual([{ type: 'finish', reason: 'tool_calls' }, { type: 'finish', reason: 'tool_calls' }, { type: 'finish', reason: 'stop' }]);
    expect(textOf(rounds[2]!)).toBe('Seoul: sunny 21C · 09:00');
    expect(metrics.map((m) => [m.tools, m.session, m.prompts, m.nativeToolCalls, m.emulatedToolCalls, m.agentToolCalls])).toEqual([
      ['http', 'fresh', 1, 1, 0, 0], ['http', 'parked', 0, 1, 0, 0], ['http', 'parked', 0, 0, 0, 0],
    ]);
    expect(metrics.map((m) => [m.permissionAsked, m.permissionDenied])).toEqual([[1, 0], [1, 0], [0, 0]]);
    expect(pool.stats()).toMatchObject({ workers: 1, busy: 0 });
    expect(acpLlmMcpBridge().stats().openCalls).toBe(0);
  }, 20_000);

  // P0 12-03 (gcp3 HAND-31/33): agy renamed our server on a continued session → `Run mcp_elanous_b5d263fa_MsgList`
  // was refused as a vendor tool and the hand reported «tools blocked». Same loop, same answer, nothing refused.
  test('agy renames our MCP server (hex suffix) → its permission asks are still ours and allowed', async () => {
    const { provider, metrics } = setup('agy', { serverSuffix: 'b5d263fa' });
    const { rounds } = await toolLoop(provider, 'agy:gemini-4-hydrogen-high', { get_weather: 'sunny 21C', get_time: '09:00' });
    expect(textOf(rounds[2]!)).toBe('Seoul: sunny 21C · 09:00');
    expect(metrics.map((m) => [m.permissionAsked, m.permissionDenied, m.nativeToolCalls])).toEqual([[1, 0, 1], [1, 0, 1], [0, 0, 0]]);
  }, 20_000);

  // CAPSULE-CHILD-BRAIN-LEASE (12-09 minim5 · msb1, agy 1.5.27): agy now asks «MCP Tool Glob» with rawInput {ServerName, ToolName} —
  // every capsule implement child on agy:claude-opus-5-5 had its first tool refused and ended «tool calls 0» (89 bodies).
  test('agy 1.5.27 structured MCP call (title «MCP Tool <tool>») → ours, allowed · the loop answers', async () => {
    const { provider, metrics } = setup('agy', { callShape: 'agy-1.5.27' });
    const { rounds } = await toolLoop(provider, 'agy:claude-opus-5-5', { get_weather: 'sunny 21C', get_time: '09:00' });
    expect(textOf(rounds[2]!)).toBe('Seoul: sunny 21C · 09:00');
    expect(metrics.map((m) => [m.permissionAsked, m.permissionDenied, m.nativeToolCalls, m.agentToolCalls])).toEqual([[1, 0, 1, 0], [1, 0, 1, 0], [0, 0, 0, 0]]);
  }, 20_000);

  test('agy 1.5.27 structured call on a hex-renamed server → still ours', async () => {
    const { provider, metrics } = setup('agy', { callShape: 'agy-1.5.27', serverSuffix: 'b5d263fa' });
    const { rounds } = await toolLoop(provider, 'agy:claude-opus-5-5', { get_weather: 'sunny 21C', get_time: '09:00' });
    expect(textOf(rounds[2]!)).toBe('Seoul: sunny 21C · 09:00');
    expect(metrics.map((m) => m.permissionDenied)).toEqual([0, 0, 0]);
  }, 20_000);

  test('structured matcher: our server (or its hex twin) ⊕ a declared tool only', () => {
    const agy = mcpToolMatcher(ACP_LLM_BACKENDS.agy, 'elanous', ['Glob', 'Bash']);
    expect([{ server: 'elanous', tool: 'Glob' }, { server: 'elanous_b5d263fa', tool: 'Bash' }].map((c) => agy.hasCall(c))).toEqual([true, true]);
    expect([{ server: 'elanous', tool: 'Read' }, { server: 'other', tool: 'Glob' }, { server: 'elanous_zz99', tool: 'Glob' }, null].map((c) => agy.hasCall(c))).toEqual([false, false, false, false]);
  });

  test('our-tool matcher: exact or hex-renamed server, declared tools only', () => {
    const agy = mcpToolMatcher(ACP_LLM_BACKENDS.agy, 'elanous', ['MsgList', 'Bash', 'deadbeef_x']);
    expect(['Run mcp_elanous_MsgList', 'Run mcp_elanous_b5d263fa_MsgList', 'Run mcp_elanous_Bash', 'Run mcp_elanous_deadbeef_x'].map((l) => agy.has(l))).toEqual([true, true, true, true]);
    expect(['Run mcp_elanous_ReadFile', 'Run mcp_other_Bash', 'Run mcp_elanous_zz99_Bash', 'Run shell_command'].map((l) => agy.has(l))).toEqual([false, false, false, false]);
    const claude = mcpToolMatcher(ACP_LLM_BACKENDS.claude, 'elanous', ['Bash']);
    expect([claude.has('mcp__elanous__Bash'), claude.has('mcp__elanous__Read'), claude.has('Bash')]).toEqual([true, false, false]);
  });

  test('claude: http transport · tools pre-allowed (no permission round trip) · the session meta names the server', async () => {
    const { provider, metrics } = setup('claude', { claude: true });
    const { rounds } = await toolLoop(provider, 'claude:claude-sonnet-5-5', { get_weather: 'rain 12C', get_time: '18:30' });
    expect(textOf(rounds.at(-1)!)).toBe('Seoul: rain 12C · 18:30');
    expect(metrics.map((m) => [m.tools, m.session, m.permissionAsked, m.agentToolCalls])).toEqual([['http', 'fresh', 0, 0], ['http', 'parked', 0, 0], ['http', 'parked', 0, 0]]);
    expect(buildSessionMeta(ACP_LLM_BACKENDS.claude, 'S', 'elanous')).toEqual({
      systemPrompt: 'S\n\nTool names: every tool named in these instructions is served by the MCP server "elanous" — call it by its full name (RunShell → mcp__elanous__RunShell); a bare name is not available.',
      disableBuiltInTools: true,
      claudeCode: { options: { strictMcpConfig: true, mcpServers: {}, persistSession: true, allowedTools: ['mcp__elanous'] } },
    });
  }, 20_000);

  test('the caller never returns the result → the wait ends, the worker is freed, the next call is served', async () => {
    const { provider, pool } = setup('claude', { claude: true, policy: { toolResultWaitMs: 300 } });
    const first = await collect(provider.streamChat!([user('MARK:mcp weather?')], { model: 'claude:x', tools: TOOLS }));
    expect(callsOf(first).map((c) => c.name)).toEqual(['get_weather']);
    expect(pool.stats().busy).toBe(1);
    await new Promise((r) => setTimeout(r, 800));
    expect(pool.stats().busy).toBe(0);
    expect(textOf(await collect(provider.streamChat!([user('hi')], { model: 'claude:x' })))).toBe('2');
  }, 20_000);

  test('a peer with neither transport falls back to the JSON reply contract', () => {
    const agent = { getCapabilities: () => ({ mcp: { http: false, sse: false } }) } as unknown as PoolAgent;
    expect(pickMcpTransport({ ...ACP_LLM_BACKENDS.claude, mcp: { ...ACP_LLM_BACKENDS.claude.mcp, transports: ['http'] } }, agent)).toBeNull();
    expect(pickMcpTransport(ACP_LLM_BACKENDS.agy, agent)).toBe('http'); // agy takes http without advertising it (12-25, 1.5.25)
    expect(pickMcpTransport({ ...ACP_LLM_BACKENDS.agy, mcp: { ...ACP_LLM_BACKENDS.agy.mcp, httpUnadvertised: false } }, agent)).toBe('stdio');
    const http = { getCapabilities: () => ({ mcp: { http: true, sse: true } }) } as unknown as PoolAgent;
    expect(pickMcpTransport(ACP_LLM_BACKENDS.claude, http)).toBe('http');
  });

  test('injected session/new mcpServers non-support on claude or agy falls back to JSON emulation with tool results', async () => {
    for (const [backend, opts, model] of [
      ['claude', { claude: true, rejectMcp: true }, 'claude:claude-sonnet-5-5'],
      ['agy', { rejectMcp: true }, 'agy:gemini-4-neon-high'],
    ] as const) {
      const { provider, metrics } = setup(backend, opts);
      const messages: LLMMessage[] = [user('MARK:tool weather in Seoul?')];
      const round1 = await collect(provider.streamChat!(messages, { model, tools: TOOLS }));
      const calls = callsOf(round1);
      expect(calls.map((c) => [c.name, c.args])).toEqual([['get_weather', { city: 'Seoul' }]]);
      messages.push({ role: 'assistant', content: calls.map((c) => ({ type: 'tool_use' as const, id: c.id, name: c.name, input: c.args })) });
      messages.push({ role: 'user', content: [{ type: 'tool_result' as const, tool_use_id: calls[0]!.id, content: 'sunny 21C' }] });
      const round2 = await collect(provider.streamChat!(messages, { model, tools: TOOLS }));
      expect(textOf(round2)).toBe('Seoul is sunny, 21C.');
      expect(metrics.map((m) => [m.tools, m.emulatedToolCalls, m.nativeToolCalls])).toEqual([
        ['emulated', 1, 0],
        ['emulated', 0, 0],
      ]);
    }
  }, 20_000);

  test('injected read/write failures on http and stdio transports produce observable call/result failures', async () => {
    for (const [backend, opts, model] of [
      ['claude', { claude: true, mcpFail: 'http-read' as const }, 'claude:claude-sonnet-5-5'],
      ['claude', { claude: true, mcpFail: 'http-write' as const }, 'claude:claude-sonnet-5-5'],
      ['agy', { mcpFail: 'stdio-read' as const }, 'agy:gemini-4-neon-high'],
      ['agy', { mcpFail: 'stdio-write' as const }, 'agy:gemini-4-neon-high'],
    ] as const) {
      const { provider, pool } = setup(backend, opts);
      await expect(toolLoop(provider, model, { get_weather: 'sunny 21C', get_time: '09:00' })).rejects.toThrow();
      expect(pool.stats().busy).toBe(0);
      expect(acpLlmMcpBridge().stats().openCalls).toBe(0);
    }
  }, 20_000);
});

describe('A13 media parts — every turn\'s images, audio and video as ACP blocks', () => {
  test('agy (image · embeddedContext, no audio): images as image blocks, audio and video as embedded resources', async () => {
    const { provider } = setup('agy');
    const got = JSON.parse(textOf(await collect(provider.streamChat!([
      { role: 'user', content: [{ type: 'text', text: 'look at this' }, { type: 'image', mediaType: 'image/png', base64: 'AAAA' }] },
      { role: 'assistant', content: 'a cat' },
      { role: 'user', content: [
        { type: 'text', text: 'MARK:attach and these?' },
        { type: 'image', mediaType: 'image/jpeg', base64: 'BBBB' },
        { type: 'audio', mediaType: 'audio/wav', base64: 'CCCC' },
        { type: 'video', mediaType: 'video/mp4', base64: 'DDDD' },
      ] },
    ], {}))));
    expect(got.blocks).toEqual(['text', 'image:image/png', 'image:image/jpeg', 'resource:audio/wav', 'resource:video/mp4']);
    expect(got.text).toContain('[user]\nlook at this\n[image #1]');
    expect(got.text).toContain('[audio #3: attachment elanous://attachment/3]');
  }, 15_000);

  test('pure mapping: a peer without embeddedContext says what it could not send', () => {
    const mapped = mapMessagesToAcpPrompt([{ role: 'user', content: [{ type: 'text', text: 'q' }, { type: 'video', mediaType: 'video/mp4', base64: 'x' }] }], {}, { image: true });
    expect(mapped.blocks).toEqual([{ type: 'text', text: 'q\n[video #1 not sent: this model takes no video]' }]);
    expect(mapped.media).toEqual({ image: 0, audio: 0, resource: 0, dropped: 1 });
  });
});

describe('A14 conversations continue their session', () => {
  test('conversation keys ignore tool-call ids and edge whitespace, not content', () => {
    const a: LLMMessage[] = [user('hi '), { role: 'assistant', content: [{ type: 'tool_use', id: 'x1', name: 't', input: { b: 1, a: 2 } }] }];
    const b: LLMMessage[] = [user('hi'), { role: 'assistant', content: [{ type: 'tool_use', id: 'y9', name: 't', input: { a: 2, b: 1 } }] }];
    expect(conversationKey(a)).toBe(conversationKey(b));
    expect(conversationKey([user('hi')])).not.toBe(conversationKey([user('ho')]));
    expect(splitForContinuation([user('a'), { role: 'assistant', content: 'b' }, user('c')])).toMatchObject({ tailFrom: 2 });
    expect(splitForContinuation([user('a')])).toBeNull();
  });

  test('same worker: the next turn goes into the same open session and sends only the new user turn', async () => {
    const { provider, metrics } = setup('agy');
    const r1 = textOf(await collect(provider.streamChat!([user('MARK:echo first')], {})));
    const r2 = JSON.parse(textOf(await collect(provider.streamChat!([user('MARK:echo first'), { role: 'assistant', content: r1 }, user('MARK:echo second')], {}))));
    expect(r2.session).toBe(JSON.parse(r1).session);
    expect(r2.last).toBe('MARK:echo second');
    expect(r2.turns).toBe(2);
    expect(metrics.map((m) => m.session)).toEqual(['fresh', 'same']);
  }, 15_000);

  test('worker replaced between turns → the session is resumed in the new process', async () => {
    const state = mkdtempSync(join(tmpdir(), 'acp-llm-a14-'));
    const { provider, metrics } = setup('agy', { state, readRssMb: async () => 4096 });
    const r1 = textOf(await collect(provider.streamChat!([user('MARK:echo first')], {})));
    await new Promise((r) => setTimeout(r, 200)); // memory cap recycles the worker
    const r2 = JSON.parse(textOf(await collect(provider.streamChat!([user('MARK:echo first'), { role: 'assistant', content: r1 }, user('MARK:echo second')], {}))));
    expect(r2.pid).not.toBe(JSON.parse(r1).pid);
    expect([r2.session, r2.how, r2.last, r2.turns]).toEqual([JSON.parse(r1).session, 'resumed', 'MARK:echo second', 2]);
    expect(metrics.map((m) => m.session)).toEqual(['fresh', 'resume']);
  }, 15_000);

  test('claude: the session is busy on another worker → forked (then resumed) on a second worker', async () => {
    const state = mkdtempSync(join(tmpdir(), 'acp-llm-a14f-'));
    // 근거: #42153 — two workers, so the conversation's worker can be busy while the other serves the fork.
    const { provider, metrics } = setup('claude', { claude: true, state, policy: { maxWorkers: 2 } });
    const r1 = textOf(await collect(provider.streamChat!([user('MARK:echo first')], { model: 'claude:x' })));
    const busy = collect(provider.streamChat!([user('MARK:sleep1500')], { model: 'claude:x' }));
    await new Promise((r) => setTimeout(r, 100));
    const r2 = JSON.parse(textOf(await collect(provider.streamChat!([user('MARK:echo first'), { role: 'assistant', content: r1 }, user('MARK:echo second')], { model: 'claude:x' }))));
    await busy;
    expect([r2.forkedFrom, r2.how, r2.last]).toEqual([JSON.parse(r1).session, 'resumed', 'MARK:echo second']);
    expect(r2.session).not.toBe(JSON.parse(r1).session);
    expect(metrics.find((m) => m.session === 'fork')).toBeDefined();
  }, 20_000);
});

describe('A15 steering and goal (claude extensions, used when advertised)', () => {
  test('urgent input is injected into the running answer; the tool loop is told not to cut the stream', async () => {
    const { provider, metrics, pool } = setup('claude', { claude: true });
    let given = false;
    const drain = () => { if (given) return []; given = true; return ['please also mention XYZ']; };
    const run = collect(provider.streamChat!([user('MARK:steer')], { model: 'claude:claude-opus-5-5-high', sessionId: 'eln-steer-1', drainPendingUserInput: drain }));
    await new Promise((r) => setTimeout(r, 400));
    signalUrgentSteer('eln-steer-1');
    const text = textOf(await run);
    expect(text.startsWith('steered: ')).toBe(true);
    expect(text).toContain('please also mention XYZ');
    expect(metrics[0]!.steered).toBe(1);
    expect(provider.steersInPlace!()).toBe(true);
    const caps = acpLlmCapabilities('claude', pool);
    expect([caps.steering, caps.goal, caps.tools.native]).toEqual([true, true, 'http']);
    expect(caps.continuation).toEqual(['same-session', 'resume', 'load', 'fork', 'transcript']);
  }, 15_000);

  test('agy (v1) steers through the v2 shim: the tool loop hands interrupts to the session (ACP-V1-PEER-V2-SHIM)', async () => {
    const { provider } = setup('agy');
    await collect(provider.streamChat!([user('hi')], {}));
    expect(provider.steersInPlace!()).toBe(true);
  }, 15_000);

  test('a goal set between turns is on the session the next turn continues', async () => {
    const { provider } = setup('claude', { claude: true });
    const r1 = textOf(await collect(provider.streamChat!([user('MARK:echo start')], { model: 'claude:x', sessionId: 'eln-goal-1', personReads: true })));
    expect(await acpLlmSteer('eln-goal-1', { goal: 'ship the release' })).toBe('goal-set');
    const r2 = textOf(await collect(provider.streamChat!([user('MARK:echo start'), { role: 'assistant', content: r1 }, user('MARK:goal')], { model: 'claude:x', sessionId: 'eln-goal-1' })));
    expect(r1).toContain('x is not available right now'); // the line about the model is part of the answer, and the session still goes on
    expect(r2).toBe('goal=ship the release');
    expect(await acpLlmSteer('eln-nobody', { goal: null })).toBe('no-session');
  }, 15_000);
});
