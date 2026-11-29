import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { createHmac } from 'node:crypto';
import { dirname, join } from 'node:path';
import { createWebhookSource } from '../workflow-runtime/triggers/webhook-source.js';
import { dispatchGraphTriggerRun } from '../loops/graph-trigger-dispatch.js';
import { listGraphRuns } from './runner.js';
import { graphApiTrigger, handlePluginGraphApiRun, handlePluginGraphWebhook } from './plugin-graph-entry.js';

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

function fixture(): string {
  const dir = mkdtempSync(join(tmpdir(), 'plugin-graph-entry-'));
  dirs.push(dir);
  const file = join(dir, 'graph.yaml');
  writeFileSync(file, `graph_id: fixture\ntriggers:\n  api:\n    auth: operator\n    run_scope: instance\n    input_schema:\n      type: object\n      required: [item]\n      properties:\n        item: { type: string }\n  webhook:\n    method: POST\n    path: /hooks/fixture\n    auth: { type: bearer, token: test-secret }\n`);
  return file;
}

test('plugin graph API validates declared input before enqueue and rejects ambiguous IDs', async () => {
  const file = fixture();
  const calls: unknown[] = [];
  const dispatch = (async (input: unknown) => { calls.push(input); return {} as never; }) as NonNullable<Parameters<typeof handlePluginGraphApiRun>[2]>['dispatch'];
  const request = (body: string, key = 'request-0001') => new Request('http://localhost/v1/graph-plugins/fixture/run', {
    method: 'POST', headers: { 'idempotency-key': key }, body,
  });
  const deps = { graphFiles: [file], stateRoot: dirname(file), dispatch };
  expect((await handlePluginGraphApiRun(request('{"item":7}'), 'fixture', deps)).status).toBe(422);
  expect((await handlePluginGraphApiRun(request('bad'), 'fixture', deps)).status).toBe(400);
  expect((await handlePluginGraphApiRun(new Request('http://localhost/v1/graph-plugins/fixture/run', {
    method: 'POST', body: '{"item":"ok"}',
  }), 'fixture', deps)).status).toBe(400);
  expect(calls).toHaveLength(0);
  const accepted = await handlePluginGraphApiRun(request('{"item":"ok"}'), 'fixture', deps);
  expect(accepted.status).toBe(202);
  expect((await accepted.json()).runId).toBeString();
  expect(calls).toHaveLength(1);
  expect((await handlePluginGraphApiRun(request('{"item":"ok"}'), 'fixture', { graphFiles: [file, file], dispatch })).status).toBe(409);
});

test('API declaration rejects missing operator auth and malformed schema', () => {
  expect(() => graphApiTrigger({ graph_id: 'fixture', triggers: { api: { auth: 'none', input_schema: { type: 'object' } } } })).toThrow();
  expect(() => graphApiTrigger({ graph_id: 'fixture', triggers: { api: { auth: 'operator', input_schema: { type: 'object', properties: { item: { type: 'secret' } } } } } })).toThrow();
  expect(() => graphApiTrigger({ graph_id: 'fixture', triggers: { api: { auth: 'operator', input_schema: { type: 'object' } } } })).toThrow('run_scope: instance');
  expect(() => graphApiTrigger({ graph_id: 'fixture', triggers: { api: { auth: 'operator', run_scope: 'global', input_schema: { type: 'object' } } } })).toThrow('run_scope: instance');
});

test('unrelated broken installed graphs are isolated, while a duplicate target ID is refused', async () => {
  const file = fixture();
  const badYaml = join(dirname(file), 'broken.yaml');
  const badApi = join(dirname(file), 'unrelated.yaml');
  const duplicate = join(dirname(file), 'duplicate.yaml');
  writeFileSync(badYaml, 'graph_id: [');
  writeFileSync(badApi, 'graph_id: unrelated\ntriggers:\n  api: { auth: none }\n');
  writeFileSync(duplicate, 'graph_id: fixture\ntriggers:\n  api: { auth: none }\n');
  const calls: unknown[] = [];
  const dispatch = (async (input: unknown) => { calls.push(input); return {} as never; }) as NonNullable<Parameters<typeof handlePluginGraphApiRun>[2]>['dispatch'];
  const request = () => new Request('http://localhost/v1/graph-plugins/fixture/run', {
    method: 'POST', headers: { 'idempotency-key': 'request-0001' }, body: '{"item":"ok"}',
  });
  expect((await handlePluginGraphApiRun(request(), 'fixture', { graphFiles: [badYaml, badApi, file], stateRoot: dirname(file), dispatch })).status).toBe(202);
  expect(calls).toHaveLength(1);
  expect((await handlePluginGraphApiRun(request(), 'fixture', { graphFiles: [file, duplicate], dispatch })).status).toBe(409);
  expect((await handlePluginGraphApiRun(request(), 'fixture', { graphFiles: [duplicate], dispatch })).status).toBe(503);
});

test('API trigger binds concurrent and restarted delivery to one run and rejects a changed body', async () => {
  const file = fixture();
  const root = dirname(file);
  writeFileSync(file, readFileSync(file, 'utf8') + 'version: 1\nentry_node: done\nterminal_nodes: [done]\nnodes:\n  - { node_id: done, kind: gate, recipe: none, max_visits: 1 }\nedges: []\n');
  writeFileSync(join(root, 'recipes.yaml'), '{}\n');
  const deliveries: Array<ReturnType<typeof dispatchGraphTriggerRun>> = [];
  const dispatch: typeof dispatchGraphTriggerRun = (input, options) => {
    const delivery = dispatchGraphTriggerRun(input, options);
    deliveries.push(delivery);
    return delivery;
  };
  const request = (body = '{"item":"ok"}') => new Request('http://localhost/v1/graph-plugins/fixture/run', {
    method: 'POST', headers: { 'idempotency-key': 'request-0001' }, body,
  });
  const deps = { graphFiles: [file], stateRoot: root, dispatch };
  const [first, concurrent] = await Promise.all([
    handlePluginGraphApiRun(request(), 'fixture', deps), handlePluginGraphApiRun(request(), 'fixture', deps),
  ]);
  expect(first.status).toBe(202);
  expect(concurrent.status).toBe(202);
  const runId = (await first.json()).runId;
  expect((await concurrent.json()).runId).toBe(runId);
  expect((await handlePluginGraphApiRun(request('{"item":"changed"}'), 'fixture', deps)).status).toBe(409);
  const malformed = await handlePluginGraphApiRun(request('bad'), 'fixture', deps);
  expect(malformed.status).toBe(409);
  expect(await malformed.json()).toEqual({ error: 'idempotency-conflict' });
  const wrongSchema = await handlePluginGraphApiRun(request('{"item":7}'), 'fixture', deps);
  expect(wrongSchema.status).toBe(409);
  expect(await wrongSchema.json()).toEqual({ error: 'idempotency-conflict' });
  expect(deliveries).toHaveLength(2);
  await Promise.all(deliveries);
  const restarted = await handlePluginGraphApiRun(request(), 'fixture', { graphFiles: [file], stateRoot: root, dispatch });
  expect((await restarted.json()).runId).toBe(runId);
  await Promise.all(deliveries);
  expect(listGraphRuns(root).runs.filter(run => run.graphId === 'fixture')).toHaveLength(1);
  const state = JSON.parse(readFileSync(join(root, 'graph-runs', 'fixture', `${runId}.json`), 'utf8')) as { input: unknown; status: string };
  expect(state.input).toEqual({ item: 'ok' });
  expect(state.status).toBe('done');
});

test('unkeyed authenticated webhook deliveries each use the trigger registry', async () => {
  const file = fixture();
  const root = dirname(file);
  writeFileSync(file, readFileSync(file, 'utf8') + 'version: 1\nentry_node: done\nterminal_nodes: [done]\nnodes:\n  - { node_id: done, kind: gate, recipe: none, max_visits: 1 }\nedges: []\n');
  writeFileSync(join(root, 'recipes.yaml'), '{}\n');
  const deliveries: Array<ReturnType<typeof dispatchGraphTriggerRun>> = [];
  const dispatch: typeof dispatchGraphTriggerRun = (input, options) => {
    const result = dispatchGraphTriggerRun(input, options); deliveries.push(result); return result;
  };
  const source = createWebhookSource();
  source.subscribeGraph(file, request => handlePluginGraphWebhook(file, request, undefined, { stateRoot: root, dispatch }));
  await source.start();
  const request = { method: 'POST', path: '/hooks/fixture', body: '{"item":"ok"}' };
  expect((await source.dispatch({ ...request, headers: {} }))?.status).toBe(401);
  expect(deliveries).toHaveLength(0);
  const first = await source.dispatch({ ...request, headers: { authorization: 'Bearer test-secret' } });
  const second = await source.dispatch({ ...request, headers: { authorization: 'Bearer test-secret' } });
  expect(first?.status).toBe(202);
  expect(second?.status).toBe(202);
  const firstRunId = JSON.parse(first!.body).runId as string;
  const secondRunId = JSON.parse(second!.body).runId as string;
  expect(firstRunId).not.toBe(secondRunId);
  console.info(`intake-evidence webhook-unkeyed first=${firstRunId} second=${secondRunId}`);
  await Promise.all(deliveries);
  expect(listGraphRuns(root).runs.filter(run => run.graphId === 'fixture')).toHaveLength(2);
  for (const runId of [firstRunId, secondRunId]) {
    const state = JSON.parse(readFileSync(join(root, 'graph-runs', 'fixture', `${runId}.json`), 'utf8'));
    expect(state.runId).toBe(runId);
    expect(state.status).toBe('done');
    expect(state.input).toEqual({ webhook: { method: 'POST', path: '/hooks/fixture', body: { item: 'ok' } } });
  }
  await source.stop();
});

test('authenticated graph webhook pins delivery identity and rejects changed bodies', async () => {
  const file = fixture();
  const root = dirname(file);
  writeFileSync(file, readFileSync(file, 'utf8') + 'version: 1\nentry_node: done\nterminal_nodes: [done]\nnodes:\n  - { node_id: done, kind: gate, recipe: none, max_visits: 1 }\nedges: []\n');
  writeFileSync(join(root, 'recipes.yaml'), '{}\n');
  const deliveries: Array<ReturnType<typeof dispatchGraphTriggerRun>> = [];
  const dispatch: typeof dispatchGraphTriggerRun = (input, options) => {
    const delivery = dispatchGraphTriggerRun(input, options);
    deliveries.push(delivery);
    return delivery;
  };
  const source = createWebhookSource();
  source.subscribeGraph(file, request => handlePluginGraphWebhook(file, request, undefined, { stateRoot: dirname(file), dispatch }));
  await source.start();
  const request = { method: 'POST', path: '/hooks/fixture', body: '{"item":"ok"}', headers: { authorization: 'Bearer test-secret', 'Idempotency-Key': 'delivery-0001' } };
  expect((await source.dispatch({ ...request, headers: { 'Idempotency-Key': 'delivery-0001' } }))?.status).toBe(401);
  const first = await source.dispatch(request);
  const retry = await source.dispatch(request);
  expect(first?.status).toBe(202);
  expect(retry?.body).toBe(first?.body);
  expect(deliveries).toHaveLength(2);
  expect((await source.dispatch({ ...request, body: '{"item":"changed"}' }))?.status).toBe(500);
  expect(deliveries).toHaveLength(2);
  expect((await source.dispatch({ ...request, headers: { ...request.headers, 'Idempotency-Key': 'short' } }))?.status).toBe(500);
  await Promise.all(deliveries);
  expect(listGraphRuns(root).runs.filter(run => run.graphId === 'fixture')).toHaveLength(1);
  const runId = JSON.parse(first!.body).runId as string;
  const state = JSON.parse(readFileSync(join(root, 'graph-runs', 'fixture', `${runId}.json`), 'utf8'));
  expect(state.input).toEqual({ webhook: { method: 'POST', path: '/hooks/fixture', body: { item: 'ok' } } });
  expect(state.status).toBe('done');
  await source.stop();
});

test('body-only HMAC rejects an unauthenticated idempotency header', async () => {
  const file = fixture();
  writeFileSync(file, readFileSync(file, 'utf8').replace('{ type: bearer, token: test-secret }', '{ type: hmac, header: x-signature, secretRef: fixture-secret, prefix: "sha256=" }'));
  const source = createWebhookSource({ resolveSecret: () => 'test-secret' });
  let fired = false;
  source.subscribeGraph(file, async () => { fired = true; return { ok: true, runId: 'unexpected' }; });
  await source.start();
  const body = '{"value":1}';
  const signature = `sha256=${createHmac('sha256', 'test-secret').update(body).digest('hex')}`;
  const response = await source.dispatch({ method: 'POST', path: '/hooks/fixture', body,
    headers: { 'x-signature': signature, 'idempotency-key': 'delivery-0001' } });
  expect(response?.status).toBe(500);
  expect(fired).toBe(false);
  await source.stop();
});

test('basic auth and sequential idempotency key boundaries cannot poison later deliveries', async () => {
  const file = fixture();
  const root = dirname(file);
  writeFileSync(file, readFileSync(file, 'utf8').replace(
    '{ type: bearer, token: test-secret }', '{ type: basic, username: user, password: pass }',
  ));
  const calls: unknown[] = [];
  const dispatch = (async (input: unknown) => { calls.push(input); return {} as never; }) as typeof dispatchGraphTriggerRun;
  const source = createWebhookSource();
  source.subscribeGraph(file, request => handlePluginGraphWebhook(file, request, undefined, { stateRoot: root, dispatch }));
  await source.start();
  try {
    const auth = `Basic ${Buffer.from('user:pass').toString('base64')}`;
    const send = (key: string, body = '{"item":"ok"}', authorization = auth) => source.dispatch({
      method: 'POST', path: '/hooks/fixture', body,
      headers: { authorization, 'IdEmPoTeNcY-kEy': key },
    });
    expect((await send('a'.repeat(8), '{"item":"wrong"}', 'Basic bad'))?.status).toBe(401);
    for (const key of ['a'.repeat(7), 'a'.repeat(129), 'bad key!']) {
      expect((await send(key))?.status).toBe(500);
    }
    expect(calls).toHaveLength(0);
    const first = await send('a'.repeat(8));
    expect(first?.status).toBe(202);
    const firstId = JSON.parse(first!.body).runId;
    expect((await send('a'.repeat(8), '{"item":"changed"}'))?.status).toBe(500);
    expect(JSON.parse((await send('a'.repeat(8)))!.body).runId).toBe(firstId);
    const other = await send('a'.repeat(128));
    expect(other?.status).toBe(202);
    expect(JSON.parse(other!.body).runId).not.toBe(firstId);
    expect(calls).toHaveLength(3);
  } finally {
    await source.stop();
  }
});
