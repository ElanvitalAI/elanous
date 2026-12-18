// ACP-NATIVE-LLM — ACP agent CLIs (agy · Claude Code) as one LLM provider.
// Scenes A1–A11 run against a fake ACP server process (test/fixtures/fake-acp-llm-server.ts)
// whose frames follow the 2026-12-03 captures. Expectations are literals, not product constants.
import { afterEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import type { AcpBackendSpec } from '../src/acp/backend-registry';
import type { LLMMessage, LLMStreamEvent } from '../src/llm';
import { ACP_LLM_BACKENDS, buildSessionMeta, modelWithEffort, parseAcpModelRef, parseAgyUsage, parseClaudeUsage, type AcpLlmBackendId } from '../src/llm/acp-llm/backends';
import { AcpLlmError, classifyAcpLlmError } from '../src/llm/acp-llm/errors';
import { AcpLlmPool, defaultPoolPolicy, type AcpPoolPolicy } from '../src/llm/acp-llm/pool';
import { acpLlmCapabilities, makeAcpLlmProvider, readAcpSubscriptionUsage, type AcpCallMetrics } from '../src/llm/acp-llm/provider';
import { mapMessagesToAcpPrompt, parseContractReply } from '../src/llm/acp-llm/prompt';
import { readPromptUsage } from '../src/llm/acp-llm/protocol';
import { getSessionSummary, recordUsage, resetSessionMetrics } from '../src/prompt-cache/metrics';
import { acpLlmProviderForModel } from '../src/llm/acp-llm/route';

const FAKE: AcpBackendSpec = {
  id: 'fake-acp-llm', label: 'fake ACP LLM server (test only)', command: 'bun',
  args: [join(import.meta.dir, 'fixtures', 'fake-acp-llm-server.ts')], npmPackage: '', npmVersion: '', transport: 'acp',
};
const GB = 1024 ** 3;
// 근거: fixture answers at once; these bound a hung scene only (ms).
const POLICY: AcpPoolPolicy = {
  ...defaultPoolPolicy(16 * GB), startProbeMs: 3_000, sessionOpenMs: 3_000,
};

const pools: AcpLlmPool[] = [];
afterEach(async () => { await Promise.all(pools.splice(0).map((p) => p.dispose())); });

function setup(backend: AcpLlmBackendId, opts: { env?: Record<string, string>; policy?: Partial<AcpPoolPolicy>; readRssMb?: (pid: number) => Promise<number | null> } = {}) {
  // PR 1 scenes pin the JSON emulation path (PR 2 serves tools over MCP when it can).
  const base = ACP_LLM_BACKENDS[backend];
  const profile = { ...base, spec: async () => FAKE, mcp: { ...base.mcp, transports: [] } };
  const pool = new AcpLlmPool(profile, {
    policy: { ...POLICY, ...opts.policy }, env: opts.env ?? {}, readRssMb: opts.readRssMb ?? (async () => 100),
  });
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

describe('model refs and backend declarations', () => {
  test('agy:/claude: refs route to the ACP provider; others do not', () => {
    expect(parseAcpModelRef('agy:gemini-4-neon-high')).toEqual({ backend: 'agy', model: 'gemini-4-neon-high' });
    expect(parseAcpModelRef('claude:claude-opus-5-5')).toEqual({ backend: 'claude', model: 'claude-opus-5-5' });
    expect(parseAcpModelRef('agy:')).toEqual({ backend: 'agy' });
    expect(parseAcpModelRef('claude-opus-5-5')).toBeNull();
    expect(parseAcpModelRef('gpt-6.1-terra')).toBeNull();
    expect(acpLlmProviderForModel('agy:gemini-4-neon-high')?.name).toBe('acp:agy');
    expect(acpLlmProviderForModel('claude:claude-sonnet-5-5')?.name).toBe('acp:claude');
    expect(acpLlmProviderForModel('openrouter/deepseek')).toBeNull();
  });

  test('system prompt lands at each backend\'s declared place', () => {
    expect(buildSessionMeta(ACP_LLM_BACKENDS.claude, 'Be terse.')).toEqual({
      systemPrompt: 'Be terse.',
      disableBuiltInTools: true,
      claudeCode: { options: { strictMcpConfig: true, mcpServers: {}, persistSession: true } },
    });
    const agy = buildSessionMeta(ACP_LLM_BACKENDS.agy, 'Be terse.') as { antigravity: { systemPrompt: { append: string } } };
    expect(agy.antigravity.systemPrompt.append.startsWith('You are being used as a plain language model through an API.')).toBe(true);
    expect(agy.antigravity.systemPrompt.append.endsWith('\n\nBe terse.')).toBe(true);
  });

  test('effort picks the agy tier id; claude ids stay as named', () => {
    expect(modelWithEffort(ACP_LLM_BACKENDS.agy, 'gemini-4-neon', 'low')).toBe('gemini-4-neon-low');
    expect(modelWithEffort(ACP_LLM_BACKENDS.agy, 'gemini-4-neon', 'max')).toBe('gemini-4-neon-xhigh');
    expect(modelWithEffort(ACP_LLM_BACKENDS.agy, 'gemini-4-neon-high', 'low')).toBe('gemini-4-neon-high');
    expect(modelWithEffort(ACP_LLM_BACKENDS.claude, 'claude-opus-5-5', 'high')).toBe('claude-opus-5-5');
  });

  test('16 GB machine → one worker, 1 GB cap; 64 GB → three', () => {
    expect(defaultPoolPolicy(16 * GB).maxWorkers).toBe(1);
    expect(defaultPoolPolicy(16 * GB).memoryCapMb).toBe(1024);
    expect(defaultPoolPolicy(32 * GB).maxWorkers).toBe(2);
    expect(defaultPoolPolicy(64 * GB).maxWorkers).toBe(3);
  });
});

describe('message mapping and tool emulation (pure)', () => {
  test('system → session prompt · history → transcript · last user → question', () => {
    const mapped = mapMessagesToAcpPrompt([
      { role: 'system', content: 'S1' }, { role: 'system', content: 'S2' },
      user('first'), { role: 'assistant', content: 'reply' }, user('second'),
    ]);
    expect(mapped.system).toBe('S1\n\nS2');
    expect(mapped.blocks).toEqual([{ type: 'text', text: '<conversation>\n[user]\nfirst\n[assistant]\nreply\n</conversation>\n[user]\nsecond' }]);
    expect(mapped.contract).toBeNull();
  });

  test('tool loop history carries tool_use and tool_result in the transcript', () => {
    const mapped = mapMessagesToAcpPrompt([
      user('weather?'),
      { role: 'assistant', content: [{ type: 'tool_use', id: 't1', name: 'get_weather', input: { city: 'Seoul' } }] },
      { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: 'sunny' }] },
    ]);
    expect(mapped.blocks[0]).toEqual({ type: 'text', text: '<conversation>\n[user]\nweather?\n[assistant]\n[assistant called tool get_weather id=t1 with {"city":"Seoul"}]\n</conversation>\n[user]\n[result of tool call id=t1]\nsunny' });
  });

  test('reply contract: fenced JSON parses · unknown tool and missing args are refused', () => {
    const contract = { kind: 'tools' as const, choice: 'auto' as const, tools: [{ name: 'get_weather', description: 'w', parameters: { type: 'object', required: ['city'], properties: { city: { type: 'string' } } } }] };
    expect(parseContractReply(contract, '```json\n{"type":"tool_calls","calls":[{"name":"get_weather","arguments":{"city":"Seoul"}}]}\n```'))
      .toEqual({ kind: 'tool_calls', calls: [{ name: 'get_weather', args: { city: 'Seoul' } }] });
    expect(parseContractReply(contract, '{"type":"final","text":"done"}')).toEqual({ kind: 'text', text: 'done' });
    expect(() => parseContractReply(contract, '{"type":"tool_calls","calls":[{"name":"rm","arguments":{}}]}')).toThrow('calls[0].name "rm" is not one of: get_weather');
    expect(() => parseContractReply(contract, '{"type":"tool_calls","calls":[{"name":"get_weather","arguments":{}}]}')).toThrow('missing required argument(s): city');
    expect(() => parseContractReply({ ...contract, choice: 'required' }, '{"type":"final","text":"x"}')).toThrow('this reply must use the "tool_calls" form');
  });
});

describe('error classes (status for the fallback layer · English sentence · raw kept)', () => {
  const agy = ACP_LLM_BACKENDS.agy;
  const claude = ACP_LLM_BACKENDS.claude;
  test('gcp1 12-03 claude wording → auth_required 401', () => {
    const e = classifyAcpLlmError(claude, { code: -32603, message: 'API Error: 401 {"type":"error","error":{"type":"authentication_error","message":"OAuth access token has been revoked"}}' }, 'prompt');
    expect(e.kind).toBe('auth_required');
    expect(e.status).toBe(401);
    expect(e.routeAway).toBe(true);
    expect(e.message).toBe('Claude Code is not signed in on this machine. To use it, run `claude` in a terminal and use /login, then try again.');
    expect(e.raw).toContain('OAuth access token has been revoked');
  });
  test('quota keeps the reset time; hang vs timeout follows the phase', () => {
    const now = () => new Date('2026-12-03T00:00:00.000Z');
    const q = classifyAcpLlmError(agy, new Error('RESOURCE_EXHAUSTED: Your quota will reset after 30s.'), 'prompt', { now });
    expect([q.kind, q.status, q.resetAt]).toEqual(['quota', 429, '2026-12-03T00:00:30.000Z']);
    expect(q.message).toBe('Antigravity has reached its subscription limit until 2026-12-03T00:00:30.000Z.');
    expect(classifyAcpLlmError(agy, new Error('ACP handshake timeout (5000ms)'), 'handshake').kind).toBe('handshake_hang');
    expect(classifyAcpLlmError(agy, new Error('ACP answer timeout (300000ms)'), 'prompt').kind).toBe('timeout');
    expect(classifyAcpLlmError(agy, { code: -32601, message: 'Method not found' }, 'prompt').kind).toBe('protocol');
    // Live 12-05 13:00–13:11Z: the claude weekly wall (-32603) was read as protocol 502 → no route-away to the next provider.
    const wall = classifyAcpLlmError(ACP_LLM_BACKENDS.claude, { code: -32603, message: "Internal error: You've hit your weekly limit · resets Dec 9 at 11am (Asia/Seoul)" }, 'prompt');
    expect([wall.kind, wall.status]).toEqual(['quota', 429]);
  });
});

describe('subscription windows (vendor status command · read only)', () => {
  test('agy -p /usage TSV (12-03 capture)', () => {
    const tsv = 'Gemini Models\tWeekly Limit Remaining\t32%\t2026-12-08T06:02:10Z\nGemini Models\tFive Hour Limit Remaining\t91%\t2026-12-02T22:02:10Z\nClaude and GPT models\tWeekly Limit Remaining\t100%\t1970-01-01T00:00:00Z\n';
    expect(parseAgyUsage(tsv)).toEqual([
      { pool: 'Gemini Models', window: 'week', remainingPct: 32, resetAt: '2026-12-08T06:02:10.000Z' },
      { pool: 'Gemini Models', window: 'five_hour', remainingPct: 91, resetAt: '2026-12-02T22:02:10.000Z' },
      { pool: 'Claude and GPT models', window: 'week', remainingPct: 100 },
    ]);
  });
  test('claude -p /usage text (12-03 capture) — Seoul 11am = 02:00Z', () => {
    const text = 'You are currently using your subscription to power your Claude Code usage\n\nCurrent week (all models): 38% used · resets Dec 9 at 11am (Asia/Seoul)\nCurrent week (Fable): 0% used · resets Dec 9 at 11am (Asia/Seoul)\n';
    expect(parseClaudeUsage(text, new Date('2026-12-03T00:00:00Z'))).toEqual([
      { pool: 'all models', window: 'week', remainingPct: 62, resetAt: '2026-12-09T02:00:00.000Z' },
      { pool: 'Fable', window: 'week', remainingPct: 100, resetAt: '2026-12-09T02:00:00.000Z' },
    ]);
  });
  test('reader runs the declared command and parses it', async () => {
    const calls: string[] = [];
    const usage = await readAcpSubscriptionUsage('agy', { run: async (cmd, args) => { calls.push(`${basename(cmd)} ${args.join(' ')}`); return 'Gemini Models\tFive Hour Limit Remaining\t5%\t2026-12-03T05:00:00Z\n'; } });
    expect(calls).toEqual(['agy -p /usage']);
    expect(usage.pools).toEqual([{ pool: 'Gemini Models', window: 'five_hour', remainingPct: 5, resetAt: '2026-12-03T05:00:00.000Z' }]);
  });
});

describe('scenes A1–A11 against the fake ACP server', () => {
  test('A1 one call, one answer · second call reuses the process and a pre-opened session', async () => {
    const { provider, metrics, pool } = setup('agy');
    const messages: LLMMessage[] = [{ role: 'system', content: 'Be terse.' }, user('MARK:echo')];
    const first = JSON.parse(textOf(await collect(provider.streamChat!(messages, { model: 'agy:gemini-4-neon-low' }))));
    await new Promise((r) => setTimeout(r, 100)); // let the spare session open
    const second = JSON.parse(textOf(await collect(provider.streamChat!(messages, { model: 'agy:gemini-4-neon-low' }))));
    expect(second.pid).toBe(first.pid);
    expect(second.model).toBe('gemini-4-neon-low');
    expect(first.meta.antigravity.systemPrompt.append.endsWith('Be terse.')).toBe(true);
    expect(metrics.map((m) => [m.warmProcess, m.warmSession, m.prompts, m.agentToolCalls])).toEqual([[false, false, 1, 0], [true, true, 1, 0]]);
    expect(metrics[1]!.openMs).toBeLessThanOrEqual(metrics[0]!.openMs);
    expect(pool.stats().workers).toBe(1);
  }, 15_000);

  test('ACP-PARITY-CACHE-FIELD: v2 idle usage → cache read/write tokens tagged with the brain, as a native turn', () => {
    // 12-03 claude-agent-acp 0.114.0 capture shape (`state_update idle usage`).
    const read = readPromptUsage({ inputTokens: 2, outputTokens: 3, cachedReadTokens: 41000, cachedWriteTokens: 560, totalTokens: 41565 }, 'claude-sonnet-5-5', 'end_turn');
    expect(read).toEqual({ model: 'claude-sonnet-5-5', inputTokens: 2, outputTokens: 3, cacheReadInputTokens: 41000, cacheCreationInputTokens: 560, stopReason: 'end_turn' });
    const usage = { provider: 'acp:claude' as const, ...read };
    expect(usage).toEqual({ provider: 'acp:claude', model: 'claude-sonnet-5-5', inputTokens: 2, outputTokens: 3, cacheReadInputTokens: 41000, cacheCreationInputTokens: 560, stopReason: 'end_turn' });
    resetSessionMetrics();
    recordUsage(usage);
    const s = getSessionSummary();
    expect(s.byProvider['acp:claude']).toEqual({ turns: 1, inputTokens: 2, outputTokens: 3, cacheReadInputTokens: 41000, cacheCreationInputTokens: 560 });
    expect(s.hitRatePct).toBe(99);
    expect(s.byProvider.unknown).toBeUndefined();
    resetSessionMetrics();
  });

  test('A1b plain text streams as deltas, then usage and finish', async () => {
    const { provider } = setup('agy');
    const events = await collect(provider.streamChat!([user('MARK:stream')], { model: 'agy:gemini-4-neon-high' }));
    expect(events.filter((e) => e.type === 'text').map((e) => (e as { delta: string }).delta)).toEqual(['one ', 'two ', 'three']);
    expect(events.at(-2)).toEqual({ type: 'usage', usage: { provider: 'acp:agy', model: 'gemini-4-neon-high', inputTokens: 21654, outputTokens: 29, cacheReadInputTokens: 0, cacheCreationInputTokens: 0, reasoningOutputTokens: 27, stopReason: 'end_turn' } });
    expect(events.at(-1)).toEqual({ type: 'finish', reason: 'stop' });
  }, 15_000);

  test('A2 tool emulation: two tools declared → tool_call → result → final answer', async () => {
    const { provider } = setup('agy');
    const tools = [
      { name: 'get_weather', description: 'Weather for a city', parameters: { type: 'object', required: ['city'], properties: { city: { type: 'string' } } } },
      { name: 'get_time', description: 'Time in a city', parameters: { type: 'object', required: ['city'], properties: { city: { type: 'string' } } } },
    ];
    const turn1 = await collect(provider.streamChat!([user('MARK:tool weather in Seoul?')], { model: 'agy:gemini-4-neon-high', tools }));
    const call = turn1.find((e) => e.type === 'tool_call') as { id: string; name: string; args: Record<string, unknown> };
    expect([call.name, call.args]).toEqual(['get_weather', { city: 'Seoul' }]);
    expect(turn1.at(-1)).toEqual({ type: 'finish', reason: 'tool_calls' });
    const turn2 = await collect(provider.streamChat!([
      user('MARK:tool weather in Seoul?'),
      { role: 'assistant', content: [{ type: 'tool_use', id: call.id, name: call.name, input: call.args }] },
      { role: 'user', content: [{ type: 'tool_result', tool_use_id: call.id, content: 'sunny 21C' }] },
    ], { model: 'agy:gemini-4-neon-high', tools }));
    expect(textOf(turn2)).toBe('Seoul is sunny, 21C.');
    expect(turn2.at(-1)).toEqual({ type: 'finish', reason: 'stop' });
  }, 15_000);

  test('A3 the agent asks for a tool → refused → asked once more → answer only', async () => {
    const { provider, metrics } = setup('agy');
    const events = await collect(provider.streamChat!([user('MARK:perm run ls')], { model: 'agy:gemini-4-neon-high' }));
    expect(textOf(events)).toBe('Answer without tools: 2');
    expect(metrics[0]).toMatchObject({ prompts: 2, agentToolCalls: 1, permissionAsked: 1, permissionDenied: 1 });
  }, 15_000);

  test('A4 sign-in missing → auth_required 401 · route away · later calls fail fast', async () => {
    const { provider, pool } = setup('agy', { env: { FAKE_ACP_LLM_AUTH: '1' } });
    const err = await collect(provider.streamChat!([user('hi')], { model: 'agy:gemini-4-neon-high' })).catch((e) => e) as AcpLlmError;
    expect([err.name, err.kind, err.status, err.routeAway]).toEqual(['AcpLlmError', 'auth_required', 401, true]);
    expect(err.message).toBe('Antigravity is not signed in on this machine. To use it, run `agy` once in a terminal and sign in with Google, then try again.');
    expect(provider.available()).toBe(false);
    const started = Date.now();
    const again = await collect(provider.streamChat!([user('hi')], {})).catch((e) => e) as AcpLlmError;
    expect(again).toBe(err);
    expect(Date.now() - started).toBeLessThan(50);
    expect(pool.stats().workers).toBe(0);
  }, 15_000);

  test('A5 start hangs → probe fails within the probe window → handshake_hang 503', async () => {
    const { provider } = setup('agy', { env: { FAKE_ACP_LLM_HANG: '1' }, policy: { startProbeMs: 400 } });
    const started = Date.now();
    const err = await collect(provider.streamChat!([user('hi')], {})).catch((e) => e) as AcpLlmError;
    expect([err.kind, err.status, err.routeAway]).toEqual(['handshake_hang', 503, true]);
    expect(Date.now() - started).toBeLessThan(2_000);
    expect(err.message).toBe('Antigravity did not start within 1 second. If this keeps happening, restart Antigravity or reinstall it.');
  }, 15_000);

  test('A6 quota → 429 with reset time · cool-down until then', async () => {
    const { provider, pool } = setup('agy');
    const err = await collect(provider.streamChat!([user('MARK:quota')], {})).catch((e) => e) as AcpLlmError;
    expect([err.kind, err.status]).toEqual(['quota', 429]);
    expect(typeof err.resetAt).toBe('string');
    expect(pool.coolingDown()).toBe(err);
    expect(provider.available()).toBe(false);
  }, 15_000);

  test('A6b claude subscription window reported rejected → quota', async () => {
    const { provider } = setup('claude');
    const err = await collect(provider.streamChat!([user('MARK:claude-limit')], { model: 'claude:claude-opus-5-5' })).catch((e) => e) as AcpLlmError;
    expect([err.kind, err.status, err.resetAt]).toEqual(['quota', 429, '2026-12-09T02:00:00.000Z']);
  }, 15_000);

  test('A7 reply breaks the JSON contract → asked again once → fixed; twice → schema_invalid', async () => {
    const { provider, metrics } = setup('agy');
    const tools = [{ name: 'get_weather', description: 'w', parameters: { type: 'object', properties: {} } }];
    const ok = await collect(provider.streamChat!([user('MARK:badjson-once')], { tools }));
    expect(textOf(ok)).toBe('fixed');
    expect(metrics[0]!.prompts).toBe(2);
    const err = await collect(provider.streamChat!([user('MARK:badjson')], { tools })).catch((e) => e) as AcpLlmError;
    expect([err.kind, err.status, err.routeAway]).toEqual(['schema_invalid', 502, false]);
  }, 15_000);

  test('A8 more callers than workers → FIFO queue on the single 16 GB worker', async () => {
    const { provider, pool } = setup('agy');
    const run = () => collect(provider.streamChat!([user('MARK:slow')], {})).then(textOf);
    const pending = [run(), run(), run()];
    await new Promise((r) => setTimeout(r, 150));
    expect(pool.stats()).toMatchObject({ workers: 1, busy: 1, waiting: 2 });
    const texts = await Promise.all(pending);
    expect(new Set(texts).size).toBe(1); // same pid served all three
    expect(texts[0]!.startsWith('slow-done pid=')).toBe(true);
  }, 15_000);

  test('A9 process dies during a call → restarted once → answer', async () => {
    const state = mkdtempSync(join(tmpdir(), 'acp-llm-a9-'));
    const { provider, metrics } = setup('agy', { env: { FAKE_ACP_LLM_STATE: state } });
    const text = textOf(await collect(provider.streamChat!([user('MARK:die-once')], {})));
    expect(text.startsWith('revived pid=')).toBe(true);
    expect(metrics[0]!.attempts).toBe(2);
  }, 15_000);

  test('A10 16 GB profile: one worker; a worker over the memory cap is recycled', async () => {
    const { provider, pool } = setup('agy', { readRssMb: async () => 4096 });
    expect(pool.policy.maxWorkers).toBe(1);
    const a = JSON.parse(textOf(await collect(provider.streamChat!([user('MARK:echo')], {}))));
    await new Promise((r) => setTimeout(r, 200));
    expect(pool.stats().workers).toBe(0);
    const b = JSON.parse(textOf(await collect(provider.streamChat!([user('MARK:echo')], {}))));
    expect(b.pid).not.toBe(a.pid);
  }, 15_000);

  test('A11 image on the last user message → ACP image block', async () => {
    const { provider } = setup('agy');
    const text = textOf(await collect(provider.streamChat!([{ role: 'user', content: [
      { type: 'text', text: 'MARK:image what is this?' }, { type: 'image', mediaType: 'image/png', base64: 'iVBORw0KGgo=' },
    ] }], {})));
    expect(text).toBe('images=1 mime=image/png');
  }, 15_000);

  test('A12 cancel mid-answer → aborted; agy\'s late chunk for that session never reaches the next call', async () => {
    // Live 12-06 (agy 1.5.25 · test universe): Esc during an agy turn → `session update … with no pending turn — dropping`.
    // The fixture sends that late chunk while the NEXT prompt is in flight, and records both cancel and send.
    const state = mkdtempSync(join(tmpdir(), 'acp-llm-a12-'));
    const { provider, metrics } = setup('agy', { env: { FAKE_ACP_LLM_STATE: state } });
    const before = JSON.parse(textOf(await collect(provider.streamChat!([user('MARK:echo')], {}))));
    const ctl = new AbortController();
    const seen: string[] = [];
    let error: unknown = null;
    try {
      for await (const e of provider.streamChat!([user('MARK:late-cancel')], { signal: ctl.signal })) {
        if (e.type === 'text') { seen.push((e as { delta: string }).delta); ctl.abort(); }
      }
    } catch (err) { error = err; }
    expect(seen.join('')).toBe('partial ');
    expect(error instanceof AcpLlmError && error.kind === 'aborted').toBe(true);
    for (let i = 0; i < 40 && !existsSync(join(state, 'cancel-received')); i++) await new Promise((r) => setTimeout(r, 50));
    expect(existsSync(join(state, 'cancel-received'))).toBe(true);
    const after = textOf(await collect(provider.streamChat!([user('MARK:echo')], {})));
    expect(existsSync(join(state, 'late-sent'))).toBe(true);
    expect(after).not.toContain('LATE-LEAK');
    const got = JSON.parse(after);
    expect(got.pid).toBe(before.pid);
    expect(metrics.at(-1)!.permissionDenied).toBe(0);
  }, 15_000);

  test('capabilities are read from the backend\'s initialize answer', async () => {
    const { provider, pool } = setup('agy');
    expect(acpLlmCapabilities('agy', pool).images).toBeNull();
    await collect(provider.streamChat!([user('hi')], {}));
    const caps = acpLlmCapabilities('agy', pool);
    expect(caps).toMatchObject({ route: 'acp:agy', protocolVersion: 1, images: true, embeddedContext: true, systemPrompt: 'append', vendorToolsOff: 'deny', authMethods: ['oauth-personal'] });
    expect(caps.session).toEqual({ load: true, resume: true, fork: false, close: true });
    // ACP-V1-PEER-V2-SHIM: agy (v1) is seen through the v2 surface — steering is part of it.
    expect(caps.extensions).toEqual(['antigravity', 'steering']);
  }, 15_000);
});

describe('claude backend — scenes A1–A4', () => {
  test('A1 system prompt replaces the preset and built-in tools are off', async () => {
    const { provider } = setup('claude');
    const got = JSON.parse(textOf(await collect(provider.streamChat!([{ role: 'system', content: 'Be terse.' }, user('MARK:echo')], { model: 'claude:claude-opus-5-5' }))));
    expect(got.meta).toEqual({ systemPrompt: 'Be terse.', disableBuiltInTools: true, claudeCode: { options: { strictMcpConfig: true, mcpServers: {}, persistSession: true } } });
    expect(got.model).toBe('claude-opus-5-5-high');
  }, 15_000);

  test('A2 tool emulation round trip', async () => {
    const { provider } = setup('claude');
    const tools = [{ name: 'get_weather', description: 'w', parameters: { type: 'object', required: ['city'], properties: { city: { type: 'string' } } } }];
    const events = await collect(provider.streamChat!([user('MARK:tool')], { model: 'claude:claude-sonnet-5-5', tools }));
    expect(events.filter((e) => e.type === 'tool_call').map((e) => (e as { name: string }).name)).toEqual(['get_weather']);
  }, 15_000);

  test('A3 a refused tool is not re-asked on claude (tools are off natively)', async () => {
    const { provider, metrics } = setup('claude');
    const events = await collect(provider.streamChat!([user('MARK:perm')], { model: 'claude:claude-sonnet-5-5' }));
    expect(textOf(events)).toBe('');
    expect(metrics[0]).toMatchObject({ prompts: 1, permissionDenied: 1 });
  }, 15_000);

  test('A4 revoked sign-in → auth_required with the claude login hint', async () => {
    const { provider } = setup('claude', { env: { FAKE_ACP_LLM_AUTH: '1' } });
    const err = await collect(provider.streamChat!([user('hi')], { model: 'claude:claude-opus-5-5' })).catch((e) => e) as AcpLlmError;
    expect([err.kind, err.status]).toEqual(['auth_required', 401]);
    expect(err.message).toBe('Claude Code is not signed in on this machine. To use it, run `claude` in a terminal and use /login, then try again.');
  }, 15_000);
});
