import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ExecutionHistoryStore } from '../../execution-history.js';
import { makeOnDeviceProvider } from '../../llm.js';
import { prepareLocalModel } from './local-model-task.js';
import { parsePluginManifest } from './manifest.js';
import { PluginTaskService } from './task-service.js';
import type { LlmProbeResult } from '../../llm/local-manager/types.js';

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });
// 출처: 내부 문서 `STUDIOS` §6b — fixture requirement chosen to test a smaller and a capable model.
const task = () => parsePluginManifest({ id: 'studio', contributes: { tasks: [{ id: 'work', command: 'never-run', local: true, localModel: { prompt: 'Summarize', minContextTokens: 4096, capabilities: ['tool_use'] } }] } }).contributes!.tasks![0]!;
function probe(context: number, port: number, capabilities = ['tool_use']): LlmProbeResult {
  return { nodeId: 'local', runtime: 'lmstudio', reachable: true, models: [{ id: 'sample-model', label: 'sample-model', nodeId: 'local', runtime: 'lmstudio', probedAt: 1, contextWindow: context, capabilities }], baseUrl: `http://localhost:${port}/v1`, warnings: [], probedAt: 1, elapsedMs: 0 };
}
function history() { const dir = mkdtempSync(join(tmpdir(), 'local-task-')); dirs.push(dir); return new ExecutionHistoryStore(join(dir, 'history.json')); }

test('local task reaches the real local brain and records its answer without spawning a command', async () => {
  let requests = 0; let sent = '';
  const server = Bun.serve({ hostname: '127.0.0.1', port: 0, async fetch(req) {
    requests++; sent = await req.text();
    return new Response('data: {"choices":[{"delta":{"content":"A local answer"},"finish_reason":null}]}\n\ndata: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream' } });
  } });
  try {
    let spawned = 0;
    const service = new PluginTaskService(history(), { prepare: t => prepareLocalModel(t, async () => probe(8192, server.port!)) });
    service.registerPluginTasks([task()], { pluginId: 'studio', pluginDir: '.', workspaceDir: '.', execution: { spawn: () => { spawned++; throw Error('shell'); } } });
    const handle = await service.run('work', { input: 'private input' }, 'studio');
    expect(handle.terminal.render()).toBe('A local answer');
    expect(service.executionList().map(r => [r.status, r.stdout])).toEqual([['done', 'A local answer']]);
    expect(requests).toBe(1); expect(sent).toContain('private input'); expect(spawned).toBe(0);
  } finally { server.stop(true); }
});

test('small, unknown and incapable models are refused before execution', async () => {
  for (const [result, reason] of [[probe(1024, 1), 'context requires 4096 tokens (available: 1024)'], [probe(0, 1), 'context requires 4096 tokens (available: 0)'], [probe(8192, 1, []), 'missing capability: tool_use']] as const) {
    await expect(prepareLocalModel(task(), async () => result)).rejects.toThrow(reason);
  }
});

test('local marker and requirements are validated', () => {
  for (const local of ['false', null, 0]) expect(() => parsePluginManifest({ id: 'studio', contributes: { tasks: [{ id: 'work', command: 'send', local }] } })).toThrow('local must be a boolean');
  for (const minContextTokens of [0, -1, '4096']) expect(() => parsePluginManifest({ id: 'studio', contributes: { tasks: [{ id: 'work', local: true, localModel: { prompt: 'x', minContextTokens } }] } })).toThrow('localModel requires');
});

test('empty responses fail and never create successful records', async () => {
  const server = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: () => new Response('data: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream' } }) });
  try {
    const service = new PluginTaskService(history(), { prepare: t => prepareLocalModel(t, async () => probe(8192, server.port!)) });
    service.registerPluginTasks([task()], { pluginId: 'studio', pluginDir: '.', workspaceDir: '.' });
    await expect(service.run('work', {}, 'studio')).rejects.toThrow('empty answer');
    expect(service.executionList().map(r => r.status)).toEqual(['failed']);
  } finally { server.stop(true); }
});

test('on-device provider refuses remote addresses and model spec overrides', async () => {
  expect(() => makeOnDeviceProvider('http://example.com/v1', 'model')).toThrow('127.0.0.1');
  expect(() => makeOnDeviceProvider('http://127.0.0.1/v1', 'local-llm:remote:model')).toThrow('Invalid on-device model identifier');
});

test('simultaneous local runs are refused while the first is preparing', async () => {
  let release!: () => void;
  const waiting = new Promise<void>(resolve => { release = resolve; });
  const service = new PluginTaskService(history(), { prepare: async t => { await waiting; return prepareLocalModel(t, async () => probe(1024, 1)); } });
  service.registerPluginTasks([task()], { pluginId: 'studio', pluginDir: '.', workspaceDir: '.' });
  const first = service.run('work', {}, 'studio');
  await expect(service.run('work', {}, 'studio')).rejects.toThrow('already running');
  release();
  await expect(first).rejects.toThrow('context requires 4096');
  expect(service.executionList()).toEqual([]);
});
