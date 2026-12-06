import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pushToolCards, type ChatBlock } from '../../apps/pwa/src/lib/chat-runtime';
import { restorableChatMessages } from '../../apps/pwa/src/lib/session-restore';
import { toolSurface } from '../boot/daemon-tools/index.js';
import { setElanousConfigDir, resetElanousConfigDir } from '../elanous-config-dir.js';
import { handleCreativeWidget } from '../nexus/api/creative-widget-route.js';
import { createProject } from '../project/project-store.js';
import { getProjectKnowledge } from '../project/project-knowledge.js';
import { createSession } from '../session/index.js';
import type { ToolRuntimeContext } from '../tool-runtime/types.js';
import { CREATIVE_WIDGET_ROUTE, creativeActions, type CreativeWidget } from './widget-contract.js';
import { CreativeWidgetExecutor, getCreativeWidgetExecutor } from './widget-executor.js';
import { loadCreativePolicy } from './widget-policy.js';
import { creativeWidgetTool } from './widget-tool.js';

const roots: string[] = [];

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'creative-scene-'));
  roots.push(root);
  const policy = loadCreativePolicy();
  policy.pollMs = 60_000;
  const started = Date.now();
  let clock = started;
  const local = join(root, policy.jobDirectory);
  const makeExecutor = (dispatch?: ConstructorParameters<typeof CreativeWidgetExecutor>[3],
    saveMedia?: ConstructorParameters<typeof CreativeWidgetExecutor>[4]) =>
    new CreativeWidgetExecutor(policy, local, () => clock, dispatch, saveMedia);
  return { root, policy, started, makeExecutor, advance: (ms: number) => { clock += ms; } };
}

function request(id: string, operation = 'poll', extra = {}) {
  return new Request('http://localhost' + CREATIVE_WIDGET_ROUTE, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ id, operation, ...extra }),
  });
}

async function run(executor: CreativeWidgetExecutor, id: string, operation = 'poll', extra = {}) {
  const response = await handleCreativeWidget(request(id, operation, extra), () => true, () => executor);
  expect(response.status).toBe(200);
  return await response.json() as CreativeWidget;
}

afterEach(() => {
  resetElanousConfigDir();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

test('the production chat tool surfaces queued, running and done jobs in live and restored chat and harvests once', async () => {
  const f = fixture();
  const state = process.env.ELANOUS_STATE_DIR;
  process.env.ELANOUS_STATE_DIR = f.root;
  setElanousConfigDir(f.root);
  try {
    const folder = join(f.root, 'project');
    mkdirSync(folder);
    const project = createProject({ name: 'Lecture', primaryFolder: folder });
    const session = createSession({ projectId: project.id });
    const surface = toolSurface('chat');
    expect(surface.specs.some((spec) => spec.name === creativeWidgetTool.name)).toBe(true);
    const result = await surface.dispatch(creativeWidgetTool.name, { provider: 'preview', prompt: 'Lecture cover' },
      { cwd: folder, sessionId: session.id, signal: new AbortController().signal });
    const webterm = toolSurface('webterm');
    const webtermResult = await webterm.dispatch(creativeWidgetTool.name,
      { provider: 'preview', prompt: 'Web terminal cover', model: 'unavailable' },
      { cwd: folder, sessionId: session.id, signal: new AbortController().signal });
    expect(webterm.specs.some((spec) => spec.name === creativeWidgetTool.name)).toBe(true);
    expect(webtermResult).toHaveProperty('creativeWidgetId');
    const blocks: ChatBlock[] = [];
    pushToolCards(blocks, result);
    const widget = blocks.find((block) => block.kind === 'creative_widget');
    if (!widget) throw new Error('The live chat result did not produce a creative card');
    const restored = restorableChatMessages([
      { role: 'tool', content: '', toolName: creativeWidgetTool.name, toolResult: JSON.stringify(result) },
      { role: 'assistant', content: 'Your creative job.' },
    ], Date.now());
    expect(restored.flatMap((message) => message.blocks ?? [])).toContainEqual(widget);

    const initial = getCreativeWidgetExecutor();
    expect(await run(initial, widget.id)).toMatchObject({ status: 'queued', queue: 1, estimated: 4 });
    const restarted = f.makeExecutor();
    const persisted = JSON.parse(readFileSync(join(f.root, f.policy.jobDirectory, widget.id), 'utf8')) as { started: number };
    f.advance(persisted.started - f.started + f.policy.providers.preview!.preview!.queueMs);
    expect(await run(restarted, widget.id)).toMatchObject({ status: 'running', thumbnail: true });
    f.advance(f.policy.providers.preview!.preview!.runMs);
    expect(await run(restarted, widget.id)).toMatchObject({ status: 'done', actual: 3, saved: true });
    expect(await run(restarted, widget.id, 'save')).toMatchObject({ saved: true });
    expect(await run(restarted, widget.id, 'select', { assetId: 'image', reason: 'Fits the lecture' })).toMatchObject({ selected: 'image' });
    const assets = join(folder, f.policy.assetDirectory);
    expect(readdirSync(assets).sort().map((name) => name.split('.').at(-1))).toEqual(expect.arrayContaining(['png', 'md']));
    expect(readdirSync(assets)).toHaveLength(2);
    const memory = getProjectKnowledge().list(project.id);
    expect(memory).toHaveLength(1);
    expect(JSON.parse(readFileSync(memory[0]!.source, 'utf8'))).toMatchObject({ prompt: 'Lecture cover', credits: 3, reason: 'Fits the lecture' });
  } finally {
    if (state === undefined) delete process.env.ELANOUS_STATE_DIR;
    else process.env.ELANOUS_STATE_DIR = state;
  }
});

test('declared tool calls cover approval, cancellation, failure, timeout, and a stable archived result', async () => {
  const f = fixture();
  const preview = f.policy.providers.preview!;
  f.policy.providers.studio = {
    ...preview, preview: undefined, mediaHosts: ['cdn.example.test'], topUpUrl: 'https://account.example.test/credits',
    statuses: { waiting: 'queued', error: 'failed', ready: 'done' },
    actions: {
      variant: { tool: 'tools.variant', args: { source: '$.assetId' } },
      upscale: { tool: 'tools.upscale', args: { source: '$.assetId' } },
      regenerate: { tool: 'tools.regenerate', args: { source: '$.jobId' } },
      rerun: { tool: 'tools.rerun', args: { prompt: '$.input.prompt' } },
    },
  };
  const calls: Array<{ tool: string; args: Record<string, unknown> }> = [];
  let estimate = 4;
  let status = 'waiting';
  let expiry = false;
  let archives = 0;
  const dispatch = async (tool: string, args: Record<string, unknown>, _context: ToolRuntimeContext) => {
    calls.push({ tool, args });
    switch (tool) {
      case 'preview.quote': return { estimated: estimate, balance: 100 };
      case 'preview.poll': return { status, results: [{ id: 'item', url: 'https://cdn.example.test/asset.png', type: 'image/png' }] };
      case 'preview.cancel': return { status: 'cancelled' };
      default: return { id: 'provider-job', status: 'waiting' };
    }
  };
  const executor = f.makeExecutor(dispatch, async () => {
    archives++;
    return expiry ? null : { id: 'archived.png', path: join(f.root, 'archive'), bytes: 10 };
  });
  const inputs = { prompt: 'A poster', model: 'image' };
  const small = await executor.begin('studio', inputs);
  expect(small.status).toBe('queued');
  status = 'ready';
  expect(await run(executor, small.id)).toMatchObject({ status: 'done', assets: [{ localUrl: '/v1/media/archived.png' }] });
  expiry = true;
  expect(await run(f.makeExecutor(dispatch), small.id)).toMatchObject({ assets: [{ localUrl: '/v1/media/archived.png' }] });
  expect(archives).toBe(1);
  for (const action of creativeActions) {
    const result = await run(executor, small.id, action, { assetId: 'item' });
    expect(result.children).toHaveLength(creativeActions.indexOf(action) + 1);
  }
  expect(calls.filter((entry) => entry.tool.startsWith('tools.'))).toEqual([
    { tool: 'tools.variant', args: { source: 'item' } },
    { tool: 'tools.upscale', args: { source: 'item' } },
    { tool: 'tools.regenerate', args: { source: 'provider-job' } },
    { tool: 'tools.rerun', args: { prompt: 'A poster' } },
  ]);

  estimate = f.policy.approvalCredits;
  const large = await executor.begin('studio', inputs);
  expect(large.status).toBe('approval');
  expect(calls.at(-1)?.tool).toBe('preview.quote');
  expect((await handleCreativeWidget(request(large.id, 'approve'), () => false, () => executor)).status).toBe(401);
  const prior = calls.filter((entry) => entry.tool === 'preview.start').length;
  estimate++;
  expect(await run(executor, large.id, 'approve', { estimated: large.estimated }))
    .toMatchObject({ status: 'approval', estimated: estimate });
  expect(await run(executor, large.id, 'approve', { estimated: large.estimated }))
    .toMatchObject({ status: 'approval', estimated: estimate });
  await Promise.all([
    run(executor, large.id, 'approve', { estimated: estimate }),
    run(executor, large.id, 'approve', { estimated: estimate }),
  ]);
  expect(calls.filter((entry) => entry.tool === 'preview.start')).toHaveLength(prior + 1);
  expect(await run(executor, large.id, 'cancel')).toMatchObject({ status: 'cancelled' });
  estimate = 120;
  expect(await executor.begin('studio', inputs)).toMatchObject({ status: 'insufficient', topUpUrl: 'https://account.example.test/credits' });
  expect(calls.at(-1)?.tool).toBe('preview.quote');

  estimate = 4;
  const failed = await executor.begin('studio', inputs);
  status = 'error';
  expect(await run(executor, failed.id)).toMatchObject({ status: 'failed' });
  const slow = await executor.begin('studio', inputs);
  f.advance(f.policy.timeoutMs);
  expect(await run(executor, slow.id)).toMatchObject({ status: 'timeout' });
});

test('only an owner session can start a creative job from chat', async () => {
  const f = fixture();
  const surface = toolSurface('chat');
  for (const gate of [{ requestOrigin: 'external-agent' }, { appDeploymentSession: 'member' }, { appDeploymentSession: 'anonymous' }]) {
    const result = await surface.dispatch(creativeWidgetTool.name, { provider: 'preview', prompt: 'Cover' },
      { cwd: f.root, signal: new AbortController().signal, ...gate } as never);
    expect(result).toEqual({ output: 'Creative jobs require an owner session.' });
  }
});

test('a transient archive fault after done is retried on the next poll and the kept file persists', async () => {
  const f = fixture();
  f.policy.providers.studio = {
    ...f.policy.providers.preview!, preview: undefined, mediaHosts: ['cdn.example.test'],
  };
  const dispatch = async (tool: string) => tool === 'preview.quote' ? { estimated: 4, balance: 100 }
    : tool === 'preview.poll' ? { status: 'done', results: [{ id: 'item', url: 'https://cdn.example.test/a.png', type: 'image/png' }] }
    : { id: 'provider-job', status: 'queued' };
  let fail = true;
  const executor = f.makeExecutor(dispatch as never, async () => {
    if (fail) throw new Error('network down');
    return { id: 'kept.png', path: join(f.root, 'kept.png'), bytes: 10 };
  });
  const job = await executor.begin('studio', { prompt: 'A poster' });
  const first = await run(executor, job.id);
  expect(first).toMatchObject({ status: 'done', archiving: true });
  expect(first.assets[0]!.localUrl).toBeUndefined();
  fail = false;
  const second = await run(f.makeExecutor(dispatch as never, async () => ({ id: 'kept.png', path: '', bytes: 10 })), job.id);
  expect(second.status).toBe('done');
  expect(second.archiving).toBeUndefined();
  expect(second.assets[0]!.localUrl).toBe('/v1/media/kept.png');
});

test('an archive fault on a job that finished near its deadline still gets its own retry window', async () => {
  const f = fixture();
  f.policy.providers.studio = { ...f.policy.providers.preview!, preview: undefined, mediaHosts: ['cdn.example.test'] };
  let status = 'running';
  const dispatch = async (tool: string) => tool === 'preview.quote' ? { estimated: 4, balance: 100 }
    : tool === 'preview.poll' ? { status, results: [{ id: 'item', url: 'https://cdn.example.test/a.png', type: 'image/png' }] }
    : { id: 'provider-job', status: 'queued' };
  let fail = true;
  const executor = f.makeExecutor(dispatch as never, async () => {
    if (fail) throw new Error('network down');
    return { id: 'late.png', path: '', bytes: 10 };
  });
  const job = await executor.begin('studio', { prompt: 'A poster' });
  f.advance(f.policy.timeoutMs - 1);
  status = 'done';
  expect(await run(executor, job.id)).toMatchObject({ status: 'done', archiving: true });
  f.advance(f.policy.timeoutMs / 2);
  expect(await run(executor, job.id)).toMatchObject({ archiving: true });
  fail = false;
  const kept = await run(executor, job.id);
  expect(kept.archiving).toBeUndefined();
  expect(kept.assets[0]!.localUrl).toBe('/v1/media/late.png');
});
