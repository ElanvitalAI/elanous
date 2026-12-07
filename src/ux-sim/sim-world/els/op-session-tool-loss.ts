import { join } from 'node:path';
import { debug } from '../../../debug/log.js';
import { ACP_LLM_BACKENDS } from '../../../llm/acp-llm/backends.js';
import { AcpLlmPool, defaultPoolPolicy } from '../../../llm/acp-llm/pool.js';
import { makeAcpLlmProvider, type AcpCallMetrics } from '../../../llm/acp-llm/provider.js';
import type { LLMMessage, LLMStreamEvent } from '../../../llm/types.js';
import { SIMKIT_METRIC_EVENT } from '../../simkit/receipt.js';
import type { SimWorldScenario, SimWorldScenarioContext } from '../types.js';

interface SyntheticTurn {
  readonly elapsedHours: number;
}

// Timestamps describe the simulated turn schedule. ACP and MCP run on real loopback.
const schedule: readonly SyntheticTurn[] = [
  { elapsedHours: 0 }, { elapsedHours: 1 }, { elapsedHours: 2 },
  { elapsedHours: 3 }, { elapsedHours: 4 },
];

const results = new Map([['get_weather', 'sunny'], ['get_time', '09:00']]);
const tools = [...results.keys()].map((name) => ({
  name, description: name, parameters: { type: 'object', properties: { city: { type: 'string' } } },
}));

async function runTurns(ctx: SimWorldScenarioContext, turns: readonly SyntheticTurn[], dropFirstOpen: boolean) {
  const profile = {
    ...ACP_LLM_BACKENDS.claude,
    spec: async () => ({
      id: 'fake-acp-llm', label: 'Synthetic ACP peer', command: process.execPath,
      args: [join(import.meta.dir, '../../../../test/fixtures/fake-acp-llm-server.ts')],
      npmPackage: '', npmVersion: '', transport: 'acp' as const,
    }),
  };
  const pool = new AcpLlmPool(profile, {
    policy: defaultPoolPolicy(16 * 1024 ** 3),
    env: { FAKE_ACP_LLM_FLAVOR: profile.id, FAKE_ACP_LLM_MCP_DROP: dropFirstOpen ? '1' : '0' },
    readRssMb: async () => 100,
  });
  const warnings: unknown[] = [];
  const unregister = debug.registerSink({
    name: 'op-session-tool-loss',
    emit(record) {
      if (record.category === 'llm.acp' && record.event === 'mcp-tools-missing' && record.level === 'warn') {
        warnings.push(record.data);
      }
    },
  });
  const metrics: AcpCallMetrics[] = [];
  const provider = makeAcpLlmProvider(profile.id, { pool, installed: () => true, onMetrics: (metric) => metrics.push(metric) });
  const messages: LLMMessage[] = [];
  const sessionId = dropFirstOpen ? 'synthetic-op-recovery' : 'synthetic-op-soak';
  let completed = 0;
  try {
    for (const { elapsedHours } of turns) {
      ctx.recorder.event('op-session.turn', { sessionId, elapsedHours });
      messages.push({ role: 'user', content: 'MARK:mcp weather and time?' });
      const expectedSession = completed === 0 ? 'fresh' : 'same';
      for (const expectedName of [...results.keys(), null]) {
        let reply = '';
        const calls: Extract<LLMStreamEvent, { type: 'tool_call' }>[] = [];
        for await (const event of provider.streamChat!(messages, { tools, sessionId })) {
          if (event.type === 'text') reply += event.delta;
          if (event.type === 'tool_call') calls.push(event);
        }
        const metric = metrics.at(-1);
        const expectedPath = expectedName === 'get_weather' ? expectedSession : 'parked';
        if (metric?.session !== expectedPath || metric.tools !== 'http' || calls.length !== (expectedName ? 1 : 0)) {
          throw new Error(`Hour ${elapsedHours}: expected ${expectedPath} with ${expectedName ?? 'a final reply'}; got ${JSON.stringify({ metric, calls, reply })}`);
        }
        if (expectedName) {
          const call = calls[0]!;
          if (call.name !== expectedName) throw new Error(`Expected ${expectedName}, got ${call.name}`);
          messages.push(
            { role: 'assistant', content: [{ type: 'tool_use', id: call.id, name: call.name, input: call.args }] },
            { role: 'user', content: [{ type: 'tool_result', tool_use_id: call.id, content: results.get(expectedName)! }] },
          );
        } else {
          if (reply !== 'Seoul: sunny · 09:00') throw new Error(`Unexpected tool-loop reply: ${reply}`);
          messages.push({ role: 'assistant', content: reply });
        }
      }
      completed++;
    }
  } finally {
    unregister();
    await pool.dispose();
  }
  return { completed, warnings, misses: metrics.reduce((sum, metric) => sum + (metric.toolsReattached ?? 0), 0) };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'OP-SESSION-TOOL-LOSS',
  title: 'Tools survive four synthetic hours and a missing attachment produces one warning',
  async run(ctx) {
    const healthy = await runTurns(ctx, schedule, false);
    const fault = await runTurns(ctx, schedule.slice(0, 1), true);
    if (healthy.misses || healthy.warnings.length || fault.misses !== 1 || fault.warnings.length !== 1) {
      return { ok: false, reason: 'tool-loss-observation', diff: JSON.stringify({ healthy, fault }) };
    }
    ctx.recorder.event(SIMKIT_METRIC_EVENT, {
      syntheticHours: schedule.at(-1)!.elapsedHours,
      healthyTurns: healthy.completed, healthyLosses: healthy.misses,
      injectedLossWarnings: fault.warnings.length, recoveredTurns: fault.completed,
    });
    return { ok: true };
  },
}];
