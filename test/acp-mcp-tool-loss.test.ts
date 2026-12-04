// ACP-MCP-TOOL-LOSS (대표 12-04 15:15 «ACP 채널 디버깅») — eln OP on acp:claude lost every tool three times in one hour
// (12-04 05:57 · 06:01 · 06:08Z: «No such tool available: MsgList / MsgPost / RunShell»). Two causes, one scene each:
//
//   A. Claude Code (claude-agent-acp 0.114 · CLI 2.1.333) reads our MCP tool list while it opens the session and gives up
//      after about a second (captured 12-04: a bridge 700 ms slow per request → the session starts without the server,
//      silently). Our bridge lives in the busy TUI process. Now: a session that did not read the list is never prompted —
//      the provider re-attaches (a new route, a new session), logged; twice in a row → the JSON reply contract.
//   B. The tool loop adds the user's mid-turn input as its own message after the tool results; the parked turn was not
//      found, a fresh session opened and the parked one stayed held (a ghost holding the worker; the next open waited 103 s).
//      Now: trailing input continues the parked turn (sent to the same session), and a call that leaves a parked turn
//      behind ends it at once.
//
// The fake plays claude (test/fixtures/fake-acp-llm-server.ts · FAKE_ACP_LLM_FLAVOR=claude · FAKE_ACP_LLM_MCP_DROP).
// Expectations are literals, not product constants. No shadow mode: the provider path the TUI runs.
import { afterEach, describe, expect, test } from 'bun:test';
import { join } from 'node:path';
import type { AcpBackendSpec } from '../src/acp/backend-registry';
import type { LLMMessage, LLMStreamEvent } from '../src/llm';
import { ACP_LLM_BACKENDS } from '../src/llm/acp-llm/backends';
import { acpLlmMcpBridge } from '../src/llm/acp-llm/mcp-bridge';
import { AcpLlmPool, defaultPoolPolicy, type AcpPoolPolicy } from '../src/llm/acp-llm/pool';
import { makeAcpLlmProvider, type AcpCallMetrics } from '../src/llm/acp-llm/provider';

const FAKE: AcpBackendSpec = {
  id: 'fake-acp-llm', label: 'fake ACP LLM server (test only)', command: 'bun',
  args: [join(import.meta.dir, 'fixtures', 'fake-acp-llm-server.ts')], npmPackage: '', npmVersion: '', transport: 'acp',
};
const GB = 1024 ** 3;
// 근거: the fixture answers at once; these bound a hung scene only (ms). 16 GB → one worker: a held worker shows as a hang.
const POLICY: AcpPoolPolicy = { ...defaultPoolPolicy(16 * GB), startProbeMs: 3_000, sessionOpenMs: 3_000, mcpListGraceMs: 300, toolResultWaitMs: 60_000 };

const pools: AcpLlmPool[] = [];
afterEach(async () => { await Promise.all(pools.splice(0).map((p) => p.dispose())); });

function setup(env: Record<string, string> = {}) {
  const profile = { ...ACP_LLM_BACKENDS.claude, spec: async () => FAKE };
  const pool = new AcpLlmPool(profile, { policy: POLICY, env: { FAKE_ACP_LLM_FLAVOR: 'claude', ...env }, readRssMb: async () => 100 });
  pools.push(pool);
  const metrics: AcpCallMetrics[] = [];
  const provider = makeAcpLlmProvider('claude', { pool, installed: () => true, onMetrics: (m) => metrics.push(m) });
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
const RESULTS: Record<string, string> = { get_weather: 'sunny 21C', get_time: '09:00' };

/** The graph's tool loop by hand. `interject` = text the loop adds as its own user message after round N's results. */
async function toolLoop(provider: ReturnType<typeof setup>['provider'], opts: { sessionId?: string; interject?: { after: number; text: string } } = {}) {
  const messages: LLMMessage[] = [user('MARK:mcp weather and time in Seoul?')];
  const rounds: LLMStreamEvent[][] = [];
  for (let i = 0; i < 5; i++) {
    const events = await collect(provider.streamChat!(messages, { model: 'claude:claude-opus-5-5', tools: TOOLS, ...(opts.sessionId ? { sessionId: opts.sessionId } : {}) }));
    rounds.push(events);
    const calls = callsOf(events);
    if (!calls.length) break;
    messages.push({ role: 'assistant', content: calls.map((c) => ({ type: 'tool_use' as const, id: c.id, name: c.name, input: c.args })) });
    messages.push({ role: 'user', content: calls.map((c) => ({ type: 'tool_result' as const, tool_use_id: c.id, content: RESULTS[c.name]! })) });
    if (opts.interject?.after === i) messages.push(user(opts.interject.text));
  }
  return { rounds, messages };
}

describe('A — a session opened without our tools is never prompted', () => {
  test('first open drops the MCP server → re-attached on a new session · the tool loop runs native to the answer', async () => {
    const { provider, metrics, pool } = setup({ FAKE_ACP_LLM_MCP_DROP: '1' });
    const { rounds } = await toolLoop(provider);
    expect(rounds.map((r) => callsOf(r).map((c) => c.name))).toEqual([['get_weather'], ['get_time'], []]);
    expect(textOf(rounds[2]!)).toBe('Seoul: sunny 21C · 09:00');
    expect(metrics.map((m) => [m.tools, m.session, m.nativeToolCalls, m.agentToolCalls, m.toolsReattached ?? 0])).toEqual([
      ['http', 'fresh', 1, 0, 1], ['http', 'parked', 1, 0, 0], ['http', 'parked', 0, 0, 0],
    ]);
    expect(pool.stats()).toMatchObject({ workers: 1, busy: 0 });
    expect(acpLlmMcpBridge().stats().openCalls).toBe(0);
  }, 20_000);

  test('dropped twice in a row → the tools go as the JSON reply contract (emulated), never a toolless answer', async () => {
    const { provider, metrics } = setup({ FAKE_ACP_LLM_MCP_DROP: '2' });
    const events = await collect(provider.streamChat!([user('MARK:tool weather in Seoul?')], { model: 'claude:claude-opus-5-5', tools: TOOLS }));
    expect(callsOf(events).map((c) => [c.name, c.args])).toEqual([['get_weather', { city: 'Seoul' }]]);
    expect(metrics.map((m) => [m.tools, m.emulatedToolCalls, m.toolsReattached ?? 0])).toEqual([['emulated', 1, 2]]);
  }, 20_000);

  test('the open path is unchanged when the tools are read: no re-attach, no extra session', async () => {
    const { provider, metrics } = setup();
    const { rounds } = await toolLoop(provider);
    expect(textOf(rounds.at(-1)!)).toBe('Seoul: sunny 21C · 09:00');
    expect(metrics.map((m) => m.toolsReattached ?? 0)).toEqual([0, 0, 0]);
  }, 20_000);
});

describe('B — mid-turn input after the tool results continues the parked turn', () => {
  test('a user message after the results: same session (parked, not fresh) · the input reaches it as the next prompt', async () => {
    const { provider, metrics, pool } = setup();
    const { rounds } = await toolLoop(provider, { sessionId: 'eln-s1', interject: { after: 0, text: 'MARK:echo mail from COS arrived' } });
    expect(metrics.map((m) => m.session)).toEqual(['fresh', 'parked', 'parked']);
    const last = textOf(rounds.at(-1)!);
    expect(last.startsWith('Seoul: sunny 21C · 09:00')).toBe(true);
    const echoed = JSON.parse(last.slice('Seoul: sunny 21C · 09:00'.length));
    expect(echoed.last).toBe('MARK:echo mail from COS arrived');
    expect(pool.stats()).toMatchObject({ workers: 1, busy: 0 });
  }, 20_000);

  test('a new call of the same eln session that leaves a parked turn behind ends it now — the one worker serves the call', async () => {
    const { provider, pool } = setup();
    const first = await collect(provider.streamChat!([user('MARK:mcp weather?')], { model: 'claude:x', tools: TOOLS, sessionId: 'eln-s2' }));
    expect(callsOf(first).map((c) => c.name)).toEqual(['get_weather']);
    expect(pool.stats().busy).toBe(1);
    // toolResultWaitMs is 60 s and the test bound 20 s: before the fix this call waited for the held worker and timed out.
    const next = await collect(provider.streamChat!([user('something else')], { model: 'claude:x', sessionId: 'eln-s2' }));
    expect(textOf(next)).toBe('2');
    expect(pool.stats()).toMatchObject({ workers: 1, busy: 0 });
    expect(acpLlmMcpBridge().stats().openCalls).toBe(0);
  }, 20_000);
});
