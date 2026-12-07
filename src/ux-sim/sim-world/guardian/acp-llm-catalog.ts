import { join } from 'node:path';
import { ACP_LLM_BACKENDS } from '../../../llm/acp-llm/backends.js';
import { AcpLlmPool, defaultPoolPolicy } from '../../../llm/acp-llm/pool.js';
import { makeAcpLlmProvider, type AcpCallMetrics } from '../../../llm/acp-llm/provider.js';
import { _setAcpLlmInnerProviderForTest, acpLlmProviderForModel } from '../../../llm/acp-llm/route.js';
import type { LLMStreamEvent } from '../../../llm/types.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ACP-LLM-CATALOG',
  title: 'ACP adapters stream through the native LLM route and reuse their workers',
  async run({ recorder, universeRoot }) {
    for (const backend of ['agy', 'claude'] as const) {
      const profile = {
        ...ACP_LLM_BACKENDS[backend],
        spec: async () => ({
          id: 'fake-acp-llm', label: 'Synthetic ACP adapter', transport: 'acp' as const,
          command: process.execPath, args: [join(import.meta.dir, '../../../../test/fixtures/fake-acp-llm-server.ts')],
          npmPackage: '', npmVersion: '',
        }),
      };
      const pool = new AcpLlmPool(profile, {
        policy: { ...defaultPoolPolicy(16 * 1024 ** 3), sessionOpenMs: 3_000, answerMs: 3_000 },
        cwd: universeRoot,
        env: { FAKE_ACP_LLM_FLAVOR: backend },
        readRssMb: async () => 100,
      });
      const metrics: AcpCallMetrics[] = [];
      _setAcpLlmInnerProviderForTest(backend, makeAcpLlmProvider(backend, {
        pool, installed: () => true, onMetrics: (call) => metrics.push(call),
      }));
      try {
        const route = acpLlmProviderForModel(`${backend}:`);
        const provider = `acp:${backend}`;
        if (!route?.streamChat || route.name !== provider) {
          return { ok: false, diff: `Expected a native streaming route for ${backend}.` };
        }
        let firstWorker: number | undefined;
        for (const turn of [1, 2]) {
          const events: LLMStreamEvent[] = [];
          for await (const event of route.streamChat([{ role: 'user', content: 'MARK:stream' }])) {
            events.push(event);
          }
          const { pids, workers, busy } = pool.stats();
          if (turn === 1) firstWorker = pids[0];
          const sameWorker = firstWorker !== undefined && pids[0] === firstWorker;
          const warmProcess = metrics.at(-1)?.warmProcess;
          const eventTypes = events.map((event) => event.type);
          const deltas = events.flatMap((event) => event.type === 'text' ? [event.delta] : []);
          const usage = events.find((event) => event.type === 'usage')?.usage;
          const finish = events.at(-1);
          recorder.event('acp-catalog.turn', { provider, turn, eventTypes, deltas, usage, warmProcess, sameWorker, workers, busy });
          if (eventTypes.join(',') !== 'text,text,text,usage,finish' || deltas.join('') !== 'one two three' ||
              usage?.provider !== provider || usage.inputTokens !== 21654 || usage.outputTokens !== 29 ||
              finish?.type !== 'finish' || finish.reason !== 'stop') {
            return { ok: false, diff: `${provider} turn ${turn} did not emit the expected native stream.` };
          }
          if (warmProcess !== (turn === 2) || !sameWorker || workers !== 1 || busy !== 0) {
            return { ok: false, diff: `${provider} turn ${turn} did not leave the original worker idle.` };
          }
        }
      } finally {
        _setAcpLlmInnerProviderForTest(backend, null);
        await pool.dispose();
      }
    }
    return { ok: true };
  },
}];
