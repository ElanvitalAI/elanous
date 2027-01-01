import { expect, test } from 'bun:test';
import { resolve } from 'node:path';
import { createMcpProxyRuntime } from '../mcp/proxy-runtime.js';
import { getToolRuntime, registerToolRuntime, unregisterToolRuntime } from './registry.js';
import { handleMcpRequest } from '../mcp/server.js';
import { buildSharedAppTools } from '../agent/shared-app-tools.js';
import { toolSurface } from '../boot/daemon-tools/index.js';
import { loadCliTools } from './cli-tool-executor.js';

const declaration = resolve(import.meta.dir, '../../plugins/creative-higgsfield/cli-tools.yaml');
const policy = resolve(import.meta.dir, '../../graphs/policies/creative-higgsfield.yaml');
const jobId = '3bf3e200-3d0c-4a42-a91f-3246b2a398d0';
const request = { model: 'nano_banana_2', prompt: 'A product photo' };
const toolNames = ['creative_generate', 'creative_cost', 'creative_account', 'creative_jobs',
  'creative_upload', 'creative_soul_id', 'creative_workflow'];

function fixture(cost: unknown, answer = false) {
  const calls: string[][] = [];
  const decisions: string[] = [];
  const tools = loadCliTools(declaration, policy, {
    session: (_, __, run) => run(async argv => {
      calls.push(argv);
      if (argv.includes('cost') || argv.includes('--cost-only')) return { credits_exact: cost };
      if (argv.includes('get')) return { id: jobId, status: 'completed' };
      return [jobId];
    }),
    confirm: async opts => {
      decisions.push(opts.prompt);
      return { answer, channel: 'terminal', elapsedMs: 0 };
    },
  });
  return {
    calls,
    decisions,
    call: (name: string, args: Record<string, unknown>) =>
      tools.find(tool => tool.id === name)!.run(args, { surface: 'mcp' }),
  };
}

test('small request quotes the exact submission, returns a job ID and can retrieve the result', async () => {
  const { calls, decisions, call } = fixture('2.5');
  const result = await call('creative_generate', request);
  expect(result).toMatchObject({ jobId, estimatedCredits: 2.5 });
  expect(calls.map(argv => argv.slice(0, 3))).toEqual([
    ['--json', 'generate', 'cost'], ['--json', 'generate', 'create'],
  ]);
  expect(calls[0].slice(3)).toEqual(calls[1].slice(3));
  expect(decisions).toEqual([]);
  expect(await call('creative_jobs', { action: 'get', id: jobId }))
    .toMatchObject({ result: { id: jobId, status: 'completed' } });
});

test('over-threshold spending requires one decision and declined spending never submits', async () => {
  const refused = fixture(46);
  expect(await refused.call('creative_generate', request)).toMatchObject({ status: 'cancelled' });
  expect(refused.calls).toHaveLength(1);
  expect(refused.decisions).toEqual(['Generate for approximately 46 credits?']);

  const approved = fixture(46, true);
  expect(await approved.call('creative_generate', request)).toMatchObject({ jobId });
  expect(approved.calls).toHaveLength(2);
  expect(approved.decisions).toHaveLength(1);

  const boundary = fixture(45);
  expect(await boundary.call('creative_generate', request)).toMatchObject({ jobId });
  expect(boundary.decisions).toHaveLength(0);
});

test('a missing quote, control flag, or local media reference cannot trigger a submission', async () => {
  const { calls, call } = fixture(undefined);
  await expect(call('creative_generate', { ...request, params: { wait: true } })).rejects.toThrow();
  await expect(call('creative_generate', { ...request, media: { image: '../credentials.json' } })).rejects.toThrow();
  await expect(call('creative_generate', { ...request, params: { items: '@private.json' } })).rejects.toThrow();
  expect(calls).toHaveLength(0);
  await expect(call('creative_generate', request)).rejects.toThrow('invalid credit estimate');
  expect(calls).toHaveLength(1);
});

test('Marketing Studio quotes through its own API and enhancement commands cannot auto-submit', async () => {
  const { calls, call } = fixture(46);
  await call('creative_workflow', { workflow: 'marketing-studio', prompt: 'A product ad', formatId: jobId });
  expect(calls).toHaveLength(1);
  expect(calls[0]).toContain('--cost-only');
  await call('creative_workflow', { workflow: 'product-photoshoot', prompt: 'A product ad', mode: 'product_shot' });
  await call('creative_workflow', { workflow: 'marketplace-cards', prompt: 'A product ad' });
  expect(calls.slice(1).every(argv => argv.includes('--enhance-only'))).toBe(true);
});

test('owner MCP, local chat and daemon chat publish the seven tools', async () => {
  const result = await handleMcpRequest({ jsonrpc: '2.0', id: 1, method: 'tools/list' });
  const listed = result.result as { tools: { name: string }[] };
  for (const specs of [listed.tools, buildSharedAppTools().specs]) {
    expect(specs.map(tool => tool.name).filter(name => name.startsWith('creative_')).sort())
      .toEqual([...toolNames].sort());
  }
  expect(toolSurface('chat').specs.map(tool => tool.name).filter(name => name.startsWith('creative_')).sort())
    .toEqual([...toolNames, 'creative_widget_generate'].sort());
  await expect(buildSharedAppTools().dispatch('creative_account', {}, {
    surface: 'tui', requestOrigin: 'external-agent',
  })).rejects.toThrow('available only to its owner');
});

test('remote Higgsfield generation remains available to chat with its widget metadata', async () => {
  const resourceUri = 'ui://higgsfield/generation-v2.html';
  const runtime = createMcpProxyRuntime({
    serverId: 'higgsfield',
    mcpTool: { name: 'generate_image', _meta: { ui: { resourceUri } } },
    client: { callTool: async () => ({ content: [{ type: 'text', text: 'Queued' }] }) },
    authorizer: { isGranted: () => true },
  });
  expect(getToolRuntime(runtime.id)).toBeUndefined();
  registerToolRuntime(runtime);
  try {
    const chat = toolSurface('chat');
    expect(chat.specs.some(spec => spec.name === 'higgsfield__generate_image')).toBe(true);
    const result = await chat.dispatch('higgsfield__generate_image', {}, { cwd: process.cwd(), signal: new AbortController().signal });
    expect(result).toMatchObject({ _meta: { ui: { resourceUri } } });
  } finally {
    unregisterToolRuntime(runtime.id);
  }
});
