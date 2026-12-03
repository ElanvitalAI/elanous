// ACP-PARITY-EFFORT (내부 문서 `ACP-PARITY` row 51) — the caller's reasoning effort reaches a claude
// brain as the adapter's `effort` session option (0.114 · captured 12-03); agy keeps it in the model id.
// ACP-SDK-2X (12-03 sim sweep): after the SDK 2.x move the client called a v1-only method, the error was
// swallowed and claude ran at effort=none. The option now rides the 2.x link (`setConfigOption`), a peer
// refusal is reported in the call metrics, and a local failure throws instead of degrading silently.
// Expectations are literals, not product constants.
import { afterEach, describe, expect, test } from 'bun:test';
import { join } from 'node:path';
import type { AcpBackendSpec } from '../src/acp/backend-registry';
import { AcpAgent } from '../src/acp/client';
import type { LLMStreamEvent } from '../src/llm';
import { ACP_LLM_BACKENDS, effortOptionValue, type AcpLlmBackendId } from '../src/llm/acp-llm/backends';
import { AcpLlmPool, defaultPoolPolicy } from '../src/llm/acp-llm/pool';
import { makeAcpLlmProvider, type AcpCallMetrics } from '../src/llm/acp-llm/provider';

const FAKE: AcpBackendSpec = {
  id: 'fake-acp-llm', label: 'fake ACP LLM server (test only)', command: 'bun',
  args: [join(import.meta.dir, 'fixtures', 'fake-acp-llm-server.ts')], npmPackage: '', npmVersion: '', transport: 'acp',
};
const pools: AcpLlmPool[] = [];
afterEach(async () => { await Promise.all(pools.splice(0).map((p) => p.dispose())); });

function provider(backend: AcpLlmBackendId, extraEnv: Record<string, string> = {}) {
  const pool = new AcpLlmPool({ ...ACP_LLM_BACKENDS[backend], spec: async () => FAKE }, {
    policy: { ...defaultPoolPolicy(16 * 1024 ** 3), startProbeMs: 3_000, sessionOpenMs: 3_000 },
    env: { ...(backend === 'claude' ? { FAKE_ACP_LLM_FLAVOR: 'claude' } : {}), ...extraEnv }, readRssMb: async () => 100,
  });
  pools.push(pool);
  const metrics: AcpCallMetrics[] = [];
  const p = makeAcpLlmProvider(backend, { pool, installed: () => true, onMetrics: (m) => metrics.push(m) });
  return { p, metrics };
}

async function text(gen: AsyncGenerator<LLMStreamEvent>): Promise<string> {
  let out = '';
  for await (const e of gen) if (e.type === 'text') out += e.delta;
  return out;
}

describe('reasoning effort on an ACP brain', () => {
  test('mapping: minimal → low · max kept · unknown dropped · agy has no option', () => {
    expect(['minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'turbo'].map((e) => effortOptionValue(ACP_LLM_BACKENDS.claude, e)))
      .toEqual(['low', 'low', 'medium', 'high', 'xhigh', 'max', null]);
    expect(effortOptionValue(ACP_LLM_BACKENDS.agy, 'high')).toBeNull();
  });

  test('claude: effort=high reaches the peer over the SDK 2.x link and the call says so', async () => {
    const { p, metrics } = provider('claude');
    expect(await text(p.streamChat!([{ role: 'user', content: 'MARK:effort' }], { model: 'claude:claude-sonnet-5-5', reasoningEffort: 'high' }))).toBe('effort=high');
    expect(metrics.map((m) => m.effort)).toEqual([{ asked: 'high', applied: true }]);
  }, 20_000);

  test('claude: a peer that refuses the option is visible in the call metrics (not silent)', async () => {
    const { p, metrics } = provider('claude', { FAKE_ACP_LLM_REFUSE_EFFORT: '1' });
    expect(await text(p.streamChat!([{ role: 'user', content: 'MARK:effort' }], { model: 'claude:claude-sonnet-5-5', reasoningEffort: 'high' }))).toBe('effort=none');
    expect(metrics.map((m) => m.effort)).toEqual([{ asked: 'high', applied: false }]);
  }, 20_000);

  test('agy: no option (effort is the model id suffix)', async () => {
    const { p, metrics } = provider('agy');
    expect(await text(p.streamChat!([{ role: 'user', content: 'MARK:effort' }], { model: 'agy:gemini-4-neon', reasoningEffort: 'high' }))).toBe('effort=none');
    expect(metrics.map((m) => m.effort)).toEqual([null]);
  }, 20_000);
});

describe('AcpAgent.setSessionConfigOption', () => {
  function agentWith(connection: unknown): AcpAgent {
    const agent = new AcpAgent({ backendId: FAKE.id, backendSpec: FAKE, env: {}, log: () => {} });
    (agent as unknown as { connection: unknown }).connection = connection;
    return agent;
  }

  test('sends sessionId · configId · value through the link', async () => {
    const calls: unknown[][] = [];
    const agent = agentWith({ setConfigOption: async (...a: unknown[]) => { calls.push(a); return { configOptions: [] }; } });
    expect(await agent.setSessionConfigOption('s-1', 'effort', 'high')).toBe(true);
    expect(calls).toEqual([['s-1', 'effort', 'high']]);
  });

  test('a JSON-RPC refusal from the peer → false', async () => {
    const agent = agentWith({ setConfigOption: async () => { throw Object.assign(new Error('effort is not offered'), { code: -32602 }); } });
    expect(await agent.setSessionConfigOption('s-1', 'effort', 'high')).toBe(false);
  });

  test('a local failure (link without the method) throws — never swallowed into effort=none', async () => {
    const agent = agentWith({});
    await expect(agent.setSessionConfigOption('s-1', 'effort', 'high')).rejects.toThrow(TypeError);
  });
});
