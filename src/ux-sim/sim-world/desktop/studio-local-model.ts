// The real task service and local brain run against a fake on-device model in the network-zero world.
import { join } from 'node:path';
import { ExecutionHistoryStore } from '../../../execution-history.js';
import { prepareLocalModel } from '../../../plugins/core/local-model-task.js';
import { parsePluginManifest } from '../../../plugins/core/manifest.js';
import { PluginTaskService } from '../../../plugins/core/task-service.js';
import { probeLmstudio } from '../../../llm/local-manager/lmstudio-probe.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'STUDIO-LOCAL-MODEL', title: 'A capable on-device model completes a local studio task',
  async run(ctx) {
    const wrong: string[] = [];
    const check = (name: string, got: unknown, want: unknown) => {
      ctx.recorder.event('local-model.check', { name, got });
      if (JSON.stringify(got) !== JSON.stringify(want)) wrong.push(`${name}: ${JSON.stringify(got)}, not ${JSON.stringify(want)}`);
    };
    let requests = 0; let prompt = ''; let spawned = 0;
    const server = Bun.serve({ hostname: '127.0.0.1', port: 0, async fetch(req) {
      requests++;
      const body = await req.json() as { messages: { content: string }[] };
      prompt = body.messages.map(m => m.content).join(' ');
      return new Response('data: {"choices":[{"delta":{"content":"Local result"},"finish_reason":null}]}\n\ndata: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream' } });
    } });
    try {
      const manifest = parsePluginManifest({ id: 'studio', contributes: { tasks: [{ id: 'local', command: 'never-run', local: true, localModel: { prompt: 'Summarize', minContextTokens: 4096, capabilities: ['tool_use'] } }] } });
      let contextWindow = 8192;
      const probe: typeof probeLmstudio = async node => {
        const result = await probeLmstudio(node, { runLocal: async () => ({ stdout: JSON.stringify({ data: [{ id: 'sample-model', max_context_length: contextWindow, capabilities: ['tool_use'] }] }), stderr: '' }) });
        return { ...result, baseUrl: `http://localhost:${server.port}/v1` };
      };
      const service = new PluginTaskService(new ExecutionHistoryStore(join(ctx.universeRoot, 'history.json')), { prepare: task => prepareLocalModel(task, probe) });
      service.registerPluginTasks(manifest.contributes!.tasks!, { pluginId: manifest.id, pluginDir: ctx.universeRoot, workspaceDir: ctx.universeRoot, execution: { spawn: () => { spawned++; throw new Error('unexpected shell'); } } });
      const result = await service.run('local', { input: 'private text' }, manifest.id);
      check('capable local model result', result.terminal.render(), 'Local result');
      check('network-zero task reaches only local fake and records result', [requests, spawned, prompt, service.executionList().map(r => [r.status, r.stdout])], [1, 0, 'Summarize\n\nprivate text', [['done', 'Local result']]]);
      contextWindow = 1024;
      const refusal = await service.run('local', {}, manifest.id).then(() => 'completed', (error: Error) => error.message);
      check('small model refused before work', [refusal, requests], ['No capable on-device model: sample-model: context requires 4096 tokens (available: 1024)', 1]);
    } finally { server.stop(true); }
    return wrong.length ? simWorldFailure(wrong.join('\n')) : { ok: true };
  },
}];
