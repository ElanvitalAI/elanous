import { Command } from 'commander';
import { registerDoctorCommand } from '../../../cli/doctor-cli.js';
import type { LlmInventory } from '../../../llm/local-manager/types.js';
import type { UserConfig } from '../../../user-config/types.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LOCAL-MODEL-FITS-THIS-PC',
  title: 'Local model fit and measured speed',
  async run(ctx) {
    const nodeId = ctx.universeRoot;
    const snapshot: LlmInventory = {
      nodes: [{ id: nodeId, label: 'test-machine', isLocal: true, lastProbedAt: 1, reachable: true, runtimes: ['ollama'], ollamaBaseUrl: 'http://127.0.0.1:11434/v1' }],
      models: [
        { id: 'small', label: 'small', nodeId, runtime: 'ollama', probedAt: 1, sizeBytes: 4 },
        { id: 'large', label: 'large', nodeId, runtime: 'ollama', probedAt: 1, sizeBytes: 9 },
        { id: 'unknown', label: 'unknown', nodeId, runtime: 'ollama', probedAt: 1 },
        { id: 'bad-chip', label: 'bad-chip', nodeId, runtime: 'ollama', probedAt: 1, sizeBytes: 2, format: 'mlx' },
        { id: 'oom', label: 'oom', nodeId, runtime: 'ollama', probedAt: 1, sizeBytes: 2 },
      ], at: 1, cached: false, warnings: [],
    };
    let time = 0;
    const calls: string[] = [];
    const output: string[] = [];
    const program = new Command();
    registerDoctorCommand(program, {
      repositoryRoot: ctx.universeRoot, readFile: path => path.endsWith('.env.example') ? 'KEY=\n' : '', exists: () => false, env: { NODE_ENV: 'test' },
      userConfig: { registry: { discovery: { firecrawl: {} } } } as UserConfig,
      readiness: { provider: 'auto' }, localLlmInventory: async () => snapshot,
      localLlmHardware: () => ({ chip: 'x64', availableBytes: 8, platform: 'linux' }),
      localLlmBenchmark: { now: () => time, chat: async (_url, id) => {
        calls.push(id); time += 2000;
        if (id === 'oom') throw new Error('out of memory');
        return 'one two three four';
      } }, out: { log: line => output.push(line) },
    });
    await program.parseAsync(['doctor', '--json'], { from: 'user' });
    const local = JSON.parse(output.join('\n')).localLlm;
    const checks = {
      measured: JSON.stringify(local.recommendations) === JSON.stringify([{ id: 'small', runtime: 'ollama', wordsPerSecond: 2 }]),
      noOversizedOrIncompatible: JSON.stringify(calls) === JSON.stringify(['small', 'oom']),
      noFailedInference: !local.recommendations.some((item: { id: string }) => item.id === 'oom'),
    };
    ctx.recorder.event('local.model-checks', checks);
    return Object.values(checks).every(Boolean) ? { ok: true } : { ok: false, diff: `Doctor recommendation checks failed: ${JSON.stringify(checks)}` };
  },
}];
