// ACP-LLM-PR2-MCP-TOOLS — claude HTTP/SSE & agy stdio session/new mcpServers, JSON-emulation fallback, transport read/write failures, and A12.
import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { AcpBackendSpec } from '../../../acp/backend-registry.js';
import type { LLMMessage, LLMStreamEvent } from '../../../llm/types.js';
import { ACP_LLM_BACKENDS, type AcpLlmBackendId } from '../../../llm/acp-llm/backends.js';
import { acpLlmMcpBridge } from '../../../llm/acp-llm/mcp-bridge.js';
import { AcpLlmPool, defaultPoolPolicy, type AcpPoolPolicy } from '../../../llm/acp-llm/pool.js';
import { makeAcpLlmProvider, type AcpCallMetrics } from '../../../llm/acp-llm/provider.js';
import type { SimWorldScenario, SimWorldScenarioContext } from '../types.js';

const REPO_ROOT = resolve(import.meta.dir, '../../../..');
const FAKE_SERVER = join(REPO_ROOT, 'test/fixtures/fake-acp-llm-server.ts');
const RELAY_SCRIPT = join(REPO_ROOT, 'src/llm/acp-llm/mcp-stdio-relay.ts');
const FAKE_SPEC: AcpBackendSpec = {
  id: 'fake-acp-llm',
  label: 'fake ACP LLM server (sim)',
  command: 'bun',
  args: [FAKE_SERVER],
  npmPackage: '',
  npmVersion: '',
  transport: 'acp',
};

const GB = 1024 ** 3;
function simPoolPolicy(): AcpPoolPolicy {
  return { ...defaultPoolPolicy(16 * GB), startProbeMs: 3_000, sessionOpenMs: 3_000, mcpListGraceMs: 300 };
}
const CLAUDE_MODEL = 'claude:sim-default';
const AGY_MODEL = 'agy:sim-default';

const TOOLS = [
  { name: 'get_weather', description: 'Weather for a city', parameters: { type: 'object', required: ['city'], properties: { city: { type: 'string' } } } },
  { name: 'get_time', description: 'Local time in a city', parameters: { type: 'object', required: ['city'], properties: { city: { type: 'string' } } } },
];

type Call = { id: string; name: string; args: Record<string, unknown> };
const callsOf = (events: LLMStreamEvent[]): Call[] => events.filter((e) => e.type === 'tool_call') as unknown as Call[];
const textOf = (events: LLMStreamEvent[]): string => events.filter((e) => e.type === 'text').map((e) => (e as { delta: string }).delta).join('');

async function collect(gen: AsyncGenerator<LLMStreamEvent>): Promise<LLMStreamEvent[]> {
  const events: LLMStreamEvent[] = [];
  for await (const e of gen) events.push(e);
  return events;
}

async function runToolLoop(
  provider: ReturnType<typeof makeAcpLlmProvider>,
  model: string,
  promptText: string,
  results: Record<string, string>,
): Promise<{ rounds: LLMStreamEvent[][] }> {
  const messages: LLMMessage[] = [{ role: 'user', content: promptText }];
  const rounds: LLMStreamEvent[][] = [];
  for (let i = 0; i < 4; i++) {
    const events = await collect(provider.streamChat!(messages, { model, tools: TOOLS }));
    rounds.push(events);
    const calls = callsOf(events);
    if (!calls.length) break;
    messages.push({ role: 'assistant', content: calls.map((c) => ({ type: 'tool_use' as const, id: c.id, name: c.name, input: c.args })) });
    messages.push({ role: 'user', content: calls.map((c) => ({ type: 'tool_result' as const, tool_use_id: c.id, content: results[c.name]! })) });
  }
  return { rounds };
}

async function withProvider<T>(
  ctx: SimWorldScenarioContext,
  tag: string,
  backend: AcpLlmBackendId,
  env: Record<string, string>,
  fn: (rig: { provider: ReturnType<typeof makeAcpLlmProvider>; pool: AcpLlmPool; metrics: AcpCallMetrics[] }) => Promise<T>,
): Promise<T> {
  const stateDir = join(ctx.universeRoot, tag);
  mkdirSync(stateDir, { recursive: true });
  const profile = { ...ACP_LLM_BACKENDS[backend], spec: async () => FAKE_SPEC };
  const pool = new AcpLlmPool(profile, {
    policy: simPoolPolicy(),
    env: { ...env, FAKE_ACP_LLM_STATE: stateDir },
    cwd: stateDir,
    readRssMb: async () => 100,
  });
  const metrics: AcpCallMetrics[] = [];
  const provider = makeAcpLlmProvider(backend, { pool, installed: () => true, onMetrics: (m) => metrics.push(m) });
  try {
    return await fn({ provider, pool, metrics });
  } finally {
    await pool.dispose();
  }
}

async function probeRelayLine(url: string, token: string, line: string): Promise<{ code?: number; message?: string }> {
  return await new Promise((resolveProbe, rejectProbe) => {
    const child = spawn(process.execPath, [RELAY_SCRIPT, url], {
      env: { ...process.env, ELANOUS_ACP_LLM_MCP_TOKEN: token },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let out = '';
    const timer = setTimeout(() => { child.kill('SIGKILL'); rejectProbe(new Error('stdio relay probe timeout')); }, 3_000);
    child.stdout.on('data', (chunk: Buffer) => {
      out += chunk.toString('utf8');
      const nl = out.indexOf('\n');
      if (nl >= 0) {
        clearTimeout(timer);
        const parsed = JSON.parse(out.slice(0, nl)) as { error?: { code?: number; message?: string } };
        child.kill('SIGTERM');
        resolveProbe(parsed.error ?? {});
      }
    });
    child.on('error', (err) => { clearTimeout(timer); rejectProbe(err); });
    child.stdin.write(`${line}\n`);
  });
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'ACP-LLM-PR2-MCP-TOOLS',
    title: 'claude HTTP/SSE and agy stdio session/new mcpServers, JSON-emulation fallback, transport read/write failures, and A12',
    async run(ctx) {
      const checks: Array<{ name: string; ok: boolean; detail?: string }> = [];
      const record = (name: string, ok: boolean, detail?: string): void => {
        checks.push({ name, ok, ...(detail ? { detail } : {}) });
        ctx.recorder.event('acp-mcp.check', { name, ok, ...(detail ? { detail } : {}) });
      };

      // 1. A12 native MCP over claude HTTP/SSE
      await withProvider(ctx, 'claude-http-a12', 'claude', { FAKE_ACP_LLM_FLAVOR: 'claude' }, async ({ provider, metrics, pool }) => {
        const { rounds } = await runToolLoop(provider, CLAUDE_MODEL, 'MARK:mcp weather and time in Seoul?', {
          get_weather: 'rain 12C',
          get_time: '18:30',
        });
        const answer = textOf(rounds.at(-1) ?? []);
        const toolsOk = rounds.map((r) => callsOf(r).map((c) => c.name)).join(';') === 'get_weather;get_time;';
        const metricsOk = metrics.map((m) => `${m.tools}:${m.session}:${m.permissionAsked}:${m.nativeToolCalls}`).join(',')
          === 'http:fresh:0:1,http:parked:0:1,http:parked:0:0';
        record('claude-http-a12', answer === 'Seoul: rain 12C · 18:30' && toolsOk && metricsOk && pool.stats().busy === 0, answer);
      });

      // 2. A12 native MCP over agy stdio
      await withProvider(ctx, 'agy-stdio-a12', 'agy', {}, async ({ provider, metrics, pool }) => {
        const { rounds } = await runToolLoop(provider, AGY_MODEL, 'MARK:mcp weather and time in Seoul?', {
          get_weather: 'sunny 21C',
          get_time: '09:00',
        });
        const answer = textOf(rounds.at(-1) ?? []);
        const toolsOk = rounds.map((r) => callsOf(r).map((c) => c.name)).join(';') === 'get_weather;get_time;';
        const metricsOk = metrics.map((m) => `${m.tools}:${m.session}:${m.permissionAsked}:${m.permissionDenied}:${m.nativeToolCalls}`).join(',')
          === 'stdio:fresh:1:0:1,stdio:parked:1:0:1,stdio:parked:0:0:0';
        record('agy-stdio-a12', answer === 'Seoul: sunny 21C · 09:00' && toolsOk && metricsOk && pool.stats().busy === 0, answer);
      });

      // 3. Injected mcpServers non-support on both claude and agy → JSON emulation fallback with returned results
      for (const [label, backend, env, model] of [
        ['claude-reject-mcp-fallback', 'claude', { FAKE_ACP_LLM_FLAVOR: 'claude', FAKE_ACP_LLM_REJECT_MCP: '1' }, CLAUDE_MODEL],
        ['claude-drop-mcp-fallback', 'claude', { FAKE_ACP_LLM_FLAVOR: 'claude', FAKE_ACP_LLM_MCP_DROP: '99' }, CLAUDE_MODEL],
        ['agy-reject-mcp-fallback', 'agy', { FAKE_ACP_LLM_REJECT_MCP: '1' }, AGY_MODEL],
      ] as const) {
        await withProvider(ctx, label, backend, env, async ({ provider, metrics }) => {
          const { rounds } = await runToolLoop(provider, model, 'MARK:tool weather in Seoul?', { get_weather: 'sunny 21C' });
          const firstCalls = callsOf(rounds[0] ?? []).map((c) => `${c.name}:${String(c.args.city)}`);
          const answer = textOf(rounds.at(-1) ?? []);
          const fallbackOk = metrics[0]?.tools === 'emulated' && metrics[0]?.emulatedToolCalls === 1 && metrics[1]?.tools === 'emulated';
          record(label, firstCalls.join(',') === 'get_weather:Seoul' && answer === 'Seoul is sunny, 21C.' && fallbackOk, answer);
        });
      }

      // 4. Injected read/write failures on HTTP/SSE and stdio transports → observable call/result failures
      for (const [label, backend, env, model] of [
        ['http-read-fail', 'claude', { FAKE_ACP_LLM_FLAVOR: 'claude', FAKE_ACP_LLM_MCP_FAIL: 'http-read' }, CLAUDE_MODEL],
        ['http-write-fail', 'claude', { FAKE_ACP_LLM_FLAVOR: 'claude', FAKE_ACP_LLM_MCP_FAIL: 'http-write' }, CLAUDE_MODEL],
        ['stdio-read-fail', 'agy', { FAKE_ACP_LLM_MCP_FAIL: 'stdio-read' }, AGY_MODEL],
        ['stdio-write-fail', 'agy', { FAKE_ACP_LLM_MCP_FAIL: 'stdio-write' }, AGY_MODEL],
      ] as const) {
        await withProvider(ctx, label, backend, env, async ({ provider, pool }) => {
          let failed = false;
          let errMsg = '';
          try {
            await runToolLoop(provider, model, 'MARK:mcp weather and time in Seoul?', { get_weather: 'sunny 21C', get_time: '09:00' });
          } catch (err) {
            failed = true;
            errMsg = err instanceof Error ? err.message : String(err);
          }
          record(label, failed && pool.stats().busy === 0 && acpLlmMcpBridge().stats().openCalls === 0, errMsg);
        });
      }

      // 5. Direct transport-level read/write fault checks on bridge (HTTP) and stdio relay
      const bridge = acpLlmMcpBridge();
      const route = await bridge.open(TOOLS);
      const httpEntry = route.entry('http') as { url: string; headers: Array<{ name: string; value: string }> };
      const headers = Object.fromEntries(httpEntry.headers.map((h) => [h.name, h.value]));
      headers['Content-Type'] = 'application/json';
      const badJsonRes = await fetch(httpEntry.url, { method: 'POST', headers, body: '{broken' });
      const badJson = await badJsonRes.json() as { error?: { code?: number } };
      record('bridge-http-read-parse-error', badJson.error?.code === -32700);

      const stdioReadErr = await probeRelayLine(httpEntry.url, route.token, '{not-json');
      record('relay-stdio-read-parse-error', stdioReadErr.code === -32700);

      const stdioWriteErr = await probeRelayLine('http://127.0.0.1:1/mcp', route.token, '{"jsonrpc":"2.0","id":7,"method":"ping"}');
      record('relay-stdio-write-unreachable', stdioWriteErr.code === -32603);
      route.close('sim done');

      const passed = checks.filter((c) => c.ok).length;
      ctx.recorder.event('simkit.metric', { tasks: checks.length, completed: passed, openCalls: bridge.stats().openCalls });
      const bad = checks.find((c) => !c.ok);
      if (bad) return { ok: false, diff: `${bad.name}: ${bad.detail ?? 'failed'}`, reason: bad.name };
      return { ok: true };
    },
  },
];
