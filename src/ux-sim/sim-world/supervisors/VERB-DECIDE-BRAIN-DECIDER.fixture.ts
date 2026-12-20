// Isolated provider boundary: the graph and ta-decide use the real production registry.
import { mock } from 'bun:test';
import { runGraph } from '../../../graph-runner/runner.js';
import { join } from 'node:path';
const mode = process.argv[2];
let calls = 0, prompt = '';
mock.module('../../../llm.js', () => ({
  getProviderForConfigAsync: async () => ({ name: 'sim-provider' }),
  streamLLM: async (messages: { content: string }[], _onChunk: unknown, opts: { onResolvedProvider: (provider: string, model: string) => void }) => {
    calls++; prompt = messages[0]?.content ?? ''; opts.onResolvedProvider('sim-provider', 'sim-model');
    if (mode === 'offline') throw new Error('fixture provider offline');
    if (mode === 'invalid') return 'not-json';
    if (mode === 'offmenu') return '{"choice":"force","why":"bad"}';
    return '```json\n{"choice":"repair","why":"tests failed"}\n```';
  },
}));
mock.module('../../../user-config.js', () => ({ getUserConfig: () => ({ llm: { model: 'sim-model' } }) }));
const s = await runGraph(join(process.cwd(), 'graphs/units/verbs/decide.yaml'), { runId: `brain-${mode}`, quiet: true, input: { ask: 'next?', context: { decider: 'brain', options: ['repair', 'wait'] }, prior: { tests: 'failed' } }, deps: { root: process.argv[3]! } });
let output: unknown; try { output = JSON.parse(String(s.nodes[0]?.output ?? '{}')); } catch { output = null; }
console.log(JSON.stringify({ status: s.status, path: s.path, error: s.nodes[0]?.error, output, calls, prompt }));
