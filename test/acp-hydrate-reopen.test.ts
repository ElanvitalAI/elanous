// DIR-ACP-HYDRATE-REOPEN — on the ACP brain a ToolSearch-hydrated tool must reach the agent.
// The agent (fake claude-agent-acp, test/fixtures/fake-acp-llm-server.ts MARK:hydrate) reads our MCP tool list once at
// session open, like Claude Code (listChanged:false). Live 12-18 22:09Z: the DIRECTOR hydrated update_plan four times and
// never could call it. Only the agent is faked; the provider, pool and MCP bridge are real.
import { afterEach, expect, test } from 'bun:test';
import { join } from 'node:path';
import type { AcpBackendSpec } from '../src/acp/backend-registry';
import type { LLMMessage, LLMStreamEvent } from '../src/llm';
import type { LLMToolSpec } from '../src/llm/tool-spec';
import { ACP_LLM_BACKENDS } from '../src/llm/acp-llm/backends';
import { acpLlmMcpBridge } from '../src/llm/acp-llm/mcp-bridge';
import { AcpLlmPool, defaultPoolPolicy } from '../src/llm/acp-llm/pool';
import { makeAcpLlmProvider, type AcpCallMetrics } from '../src/llm/acp-llm/provider';

const FAKE: AcpBackendSpec = {
  id: 'fake-acp-llm', label: 'fake ACP LLM server (test only)', command: 'bun',
  args: [join(import.meta.dir, 'fixtures', 'fake-acp-llm-server.ts')], npmPackage: '', npmVersion: '', transport: 'acp',
};
const GB = 1024 ** 3;
const pools: AcpLlmPool[] = [];
afterEach(async () => { await Promise.all(pools.splice(0).map((p) => p.dispose())); });

const spec = (name: string): LLMToolSpec => ({ name, description: name, parameters: { type: 'object', properties: {} } });

test('a tool hydrated mid-turn is callable by the agent: the turn continues on a session that lists it', async () => {
  const profile = { ...ACP_LLM_BACKENDS.claude, spec: async () => FAKE };
  const pool = new AcpLlmPool(profile, { policy: { ...defaultPoolPolicy(16 * GB), startProbeMs: 3_000, sessionOpenMs: 3_000 },
    env: { FAKE_ACP_LLM_FLAVOR: 'claude' }, readRssMb: async () => 100 });
  pools.push(pool);
  const metrics: AcpCallMetrics[] = [];
  const provider = makeAcpLlmProvider('claude', { pool, installed: () => true, onMetrics: (m) => metrics.push(m) });
  // The tool loop of src/llm.ts: a ToolSearch result grows the declared list for the remaining rounds.
  const tools: LLMToolSpec[] = [spec('ToolSearch'), spec('Bash')];
  const messages: LLMMessage[] = [{ role: 'user', content: 'MARK:hydrate record the outcome with update_plan' }];
  const called: string[] = [];
  let answer = '';
  for (let round = 0; round < 5; round++) {
    const events: LLMStreamEvent[] = [];
    for await (const e of provider.streamChat!(messages, { model: 'claude:opus', tools: [...tools], sessionId: 'dir-hydrate' })) events.push(e);
    answer += events.filter((e) => e.type === 'text').map((e) => (e as { delta: string }).delta).join('');
    const calls = events.filter((e) => e.type === 'tool_call') as unknown as Array<{ id: string; name: string; args: Record<string, unknown> }>;
    if (!calls.length) break;
    called.push(...calls.map((c) => c.name));
    for (const c of calls) if (c.name === 'ToolSearch' && !tools.some((t) => t.name === 'update_plan')) tools.push(spec('update_plan'));
    messages.push({ role: 'assistant', content: calls.map((c) => ({ type: 'tool_use' as const, id: c.id, name: c.name, input: c.args })) });
    messages.push({ role: 'user', content: calls.map((c) => ({ type: 'tool_result' as const, tool_use_id: c.id,
      content: c.name === 'ToolSearch' ? '<functions><function>{"name":"update_plan"}</function></functions>' : 'recorded' })) });
  }
  expect(called).toEqual(['ToolSearch', 'update_plan']);
  expect(answer).toContain('plan:recorded');
  expect(answer).not.toContain('NO TOOL update_plan');
  expect(acpLlmMcpBridge().stats().openCalls).toBe(0);
}, 30_000);
