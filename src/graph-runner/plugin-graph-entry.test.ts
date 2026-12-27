import { afterEach, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { routeElsHttpV1, type HttpV1Deps } from '../els/http-v1.js';
import { routeElsHook, signHook } from '../els/webhook-in.js';
import { createWebhookSource } from '../workflow-runtime/triggers/webhook-source.js';
import { dispatchGraphTriggerRun } from '../loops/graph-trigger-dispatch.js';
import { dispatchHookInGraphTrigger } from './graph-events.js';
import { listGraphRuns } from './runner.js';
import {
  createPluginGraphHookResolver,
  graphApiTrigger,
  graphHookInTriggers,
  handlePluginGraphApiRun,
  handlePluginGraphWebhook,
  installedPluginGraphHooks,
} from './plugin-graph-entry.js';

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

function fixture(): string {
  const dir = mkdtempSync(join(tmpdir(), 'plugin-graph-entry-'));
  dirs.push(dir);
  const file = join(dir, 'graph.yaml');
  writeFileSync(
    file,
    [
      'graph_id: fixture',
      'triggers:',
      '  api:',
      '    auth: operator',
      '    run_scope: instance',
      '    input_schema:',
      '      type: object',
      '      required: [item]',
      '      properties:',
      '        item: { type: string }',
      '  hook_in:',
      '    hook: fixture-hook',
      '    secret_ref: fixture.secret',
      '    danger: read',
      '',
    ].join('\n'),
  );
  return file;
}

function runnableHookGraph(
  dir: string,
  opts: { fileName?: string; graphId?: string; hook?: string; danger?: 'read' | 'write' | 'external-send'; declareEvent?: boolean } = {},
): string {
  const file = join(dir, opts.fileName ?? 'graph.yaml');
  const graphId = opts.graphId ?? 'fixture';
  const hook = opts.hook ?? 'fixture-hook';
  const danger = opts.danger ?? 'read';
  const declareEvent = opts.declareEvent ?? true;
  writeFileSync(join(dir, 'recipes.yaml'), '{}\n');
  writeFileSync(
    file,
    [
      `graph_id: ${graphId}`,
      'version: 1',
      'entry_node: done',
      'terminal_nodes: [done]',
      ...(declareEvent ? ['loop:', '  trigger:', '    events: [hook.in]'] : []),
      'triggers:',
      '  hook_in:',
      `    hook: ${hook}`,
      '    secret_ref: fixture.secret',
      `    danger: ${danger}`,
      'nodes:',
      '  - { node_id: done, kind: gate, recipe: none, max_visits: 1 }',
      'edges: []',
      '',
    ].join('\n'),
  );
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

test('v2 graph API finds graph.id and retains validation and ambiguity guards', async () => {
  const file = fixture();
  writeFileSync(file, readFileSync(file, 'utf8').replace('graph_id: fixture', 'apiVersion: elanous.dev/graph/v2\ngraph: { id: fixture }'));
  const calls: unknown[] = [];
  const dispatch = (async (input: unknown) => { calls.push(input); return {} as never; }) as NonNullable<Parameters<typeof handlePluginGraphApiRun>[2]>['dispatch'];
  const request = (body = '{"item":"ok"}') => new Request('http://localhost/v1/graph-plugins/fixture/run', {
    method: 'POST', headers: { 'idempotency-key': 'request-0001' }, body,
  });
  const deps = { graphFiles: [file], stateRoot: dirname(file), dispatch };
  expect((await handlePluginGraphApiRun(request(), 'unknown', deps)).status).toBe(404);
  expect((await handlePluginGraphApiRun(request('{"item":7}'), 'fixture', deps)).status).toBe(422);
  expect((await handlePluginGraphApiRun(request(), 'fixture', { ...deps, graphFiles: [file, file] })).status).toBe(409);
  expect((await handlePluginGraphApiRun(request(), 'fixture', deps)).status).toBe(202);
  expect(calls).toHaveLength(1);
});

test('v2 hook declaration uses graph.id and refuses invalid identity', () => {
  const doc = { apiVersion: 'elanous.dev/graph/v2', graph: { id: 'fixture' }, triggers: { hook_in: { hook: 'fixture-hook', secret_ref: 'fixture.secret', danger: 'read' } } };
  expect(graphHookInTriggers(doc)).toEqual([{ graphId: 'fixture', hook: 'fixture-hook', secretRef: 'fixture.secret', danger: 'read' }]);
  expect(() => graphHookInTriggers({ ...doc, graph: { id: '../bad' } })).toThrow('valid graph_id');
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

test('TRIGGER-WEBHOOK-ONE-DOOR: workflow-runtime webhook-router graph path and legacy declarations fail closed', async () => {
  const file = fixture();
  const source = createWebhookSource();
  const calls: string[] = [];
  source.subscribeGraph(file, async () => { calls.push('hook-in'); return { ok: true, runId: 'unexpected' }; });
  await source.start();
  expect(source.subscriptions()).toEqual([]);
  expect((await source.dispatch({ method: 'POST', path: '/hooks/fixture', headers: {}, body: '{}' }))?.status).toBe(404);
  expect(calls).toEqual([]);

  const graphFile = join(dirname(file), 'webhook-graph.yaml');
  writeFileSync(graphFile, 'graph_id: direct\ntriggers:\n  webhook:\n    method: POST\n    path: /hooks/direct\n    auth: { type: bearer, token: test-token }\n');
  source.subscribeGraph(graphFile, async request => { calls.push(request.body); return { ok: true, runId: 'direct-run' }; });
  expect((await source.dispatch({ method: 'POST', path: '/hooks/direct', headers: {}, body: 'denied' }))?.status).toBe(401);
  expect(calls).toEqual([]);
  expect((await source.dispatch({ method: 'POST', path: '/hooks/direct', headers: { authorization: 'Bearer test-token' }, body: 'accepted' }))?.status).toBe(202);
  expect(calls).toEqual(['accepted']);
  await source.stop();
  const legacyResult = await handlePluginGraphWebhook(file, { method: 'POST', path: '/hooks/fixture', body: '{}' });
  expect(legacyResult.ok).toBe(false);
  expect(legacyResult.error).toContain('TRIGGER-WEBHOOK-ONE-DOOR');
  expect(() => graphHookInTriggers({
    graph_id: 'legacy',
    triggers: { webhook: { method: 'POST', path: '/hooks/legacy', auth: { type: 'bearer', token: 'x' } } },
  })).toThrow(/TRIGGER-WEBHOOK-ONE-DOOR/);
  for (const badSecretRef of ['/etc/hosts', '../auth.json', 'nested/fixture.secret', 'a..b.secret']) {
    expect(() => graphHookInTriggers({
      graph_id: 'bad-secret',
      triggers: { hook_in: { hook: 'bad-hook', secret_ref: badSecretRef, danger: 'read' } },
    })).toThrow(/secret_ref/);
  }
});

test('TRIGGER-WEBHOOK-ONE-DOOR: plugin graph webhooks route through els HOOK-IN with signature, nonce, window and hook.in', async () => {
  const root = mkdtempSync(join(tmpdir(), 'plugin-hook-in-'));
  dirs.push(root);
  const stateDir = join(root, 'els');
  mkdirSync(stateDir, { recursive: true });
  writeFileSync(join(stateDir, 'fixture.secret'), 'plugin-secret-key\n');
  const file = runnableHookGraph(root, { graphId: 'fixture', hook: 'fixture-hook', danger: 'read' });

  const nowMs = 1_760_000_000_000; // 출처: deterministic test epoch for ±5m window check.
  const timestamp = String(Math.floor(nowMs / 1000));
  const nonces = new Map<string, number>();
  const resolver = createPluginGraphHookResolver([file]);
  const hookDeps: HttpV1Deps = {
    stateDir,
    patRoot: root,
    execute: async () => ({ exitCode: 0, message: 'unused' }),
    nonces,
    now: () => nowMs,
    resolvePluginHook: resolver,
    dispatchHookInGraphTrigger: (envelope) =>
      dispatchHookInGraphTrigger(envelope, { registryRoot: root, stateRoot: root, runRoot: root }),
  };

  const body = '{"item":"from-hook-in"}';
  const send = (nonce: string, over: { signature?: string; timestamp?: string } = {}) =>
    routeElsHttpV1(hookDeps, {
      method: 'POST',
      rawUrl: '/els/v1/hook/fixture-hook',
      body,
      source: '127.0.0.1',
      hookTimestamp: over.timestamp ?? timestamp,
      hookNonce: nonce,
      hookSignature: over.signature ?? signHook('plugin-secret-key', 'fixture-hook', over.timestamp ?? timestamp, nonce, body),
    });

  // Bad signature and expired timestamp fail closed (401)
  expect((await send('nonce-bad-0001', { signature: `sha256=${'0'.repeat(64)}` })).status).toBe(401);
  expect((await send('nonce-old-0001', { timestamp: String(Math.floor((nowMs - 600_000) / 1000)) })).status).toBe(401);
  expect(listGraphRuns(root).runs).toHaveLength(0);

  // Valid signed request through /els/v1/hook/<name> starts the plugin graph via hook.in
  const first = await send('nonce-good-0001');
  expect(first.status).toBe(202);
  const parsed = JSON.parse(first.body) as { ok: boolean; graphId: string; runId: string; disposition: string };
  expect(parsed.ok).toBe(true);
  expect(parsed.graphId).toBe('fixture');
  expect(parsed.disposition).toBe('started');
  expect(listGraphRuns(root).runs.filter((run) => run.graphId === 'fixture')).toHaveLength(1);

  // Nonce replay is refused fail-closed (401) and starts no second run
  expect((await send('nonce-good-0001')).status).toBe(401);
  expect(listGraphRuns(root).runs.filter((run) => run.graphId === 'fixture')).toHaveLength(1);
});

test('TRIGGER-WEBHOOK-ONE-DOOR: write plugin graph hook holds first firing for HITL and collides fail-closed', async () => {
  const root = mkdtempSync(join(tmpdir(), 'plugin-hook-hitl-'));
  dirs.push(root);
  const stateDir = join(root, 'els');
  mkdirSync(stateDir, { recursive: true });
  writeFileSync(join(stateDir, 'fixture.secret'), 'write-secret-key\n');
  const fileA = runnableHookGraph(root, { fileName: 'a.yaml', graphId: 'write-graph', hook: 'write-hook', danger: 'write' });
  const fileB = runnableHookGraph(root, { fileName: 'b.yaml', graphId: 'dup-graph', hook: 'write-hook', danger: 'write' });

  // Collision across two plugin graphs fails closed (neither resolves)
  expect(installedPluginGraphHooks([fileA, fileB]).has('write-hook')).toBe(false);

  const nowMs = 1_760_000_000_000; // 출처: deterministic test epoch for ±5m window check.
  const timestamp = String(Math.floor(nowMs / 1000));
  const body = '{"action":"deploy"}';
  const nonces = new Map<string, number>();
  const resolver = createPluginGraphHookResolver([fileA]);
  let hitlDecision: 'approve' | 'deny' = 'deny';
  let hitlAsks = 0;

  const fire = (nonce: string) =>
    routeElsHook(
      {
        stateDir,
        execute: async () => ({ exitCode: 0, message: 'unused' }),
        nonces,
        now: () => nowMs,
        resolvePluginHook: resolver,
        askGraphFirstFiring: async () => { hitlAsks += 1; return hitlDecision; },
        dispatchHookInGraphTrigger: (envelope) =>
          dispatchHookInGraphTrigger(envelope, { registryRoot: root, stateRoot: root, runRoot: root }),
      },
      {
        name: 'write-hook',
        body,
        timestamp,
        nonce,
        signature: signHook('write-secret-key', 'write-hook', timestamp, nonce, body),
        source: '127.0.0.1',
      },
    );

  // First firing denied -> 403 held, zero runs
  expect((await fire('nonce-hitl-0001')).status).toBe(403);
  expect(hitlAsks).toBe(1);
  expect(listGraphRuns(root).runs).toHaveLength(0);

  // Approved -> 202 started, pairing remembered
  hitlDecision = 'approve';
  expect((await fire('nonce-hitl-0002')).status).toBe(202);
  expect(hitlAsks).toBe(2);
  expect(listGraphRuns(root).runs).toHaveLength(1);

  // Subsequent firing of same pairing does not re-ask HITL
  expect((await fire('nonce-hitl-0003')).status).toBe(202);
  expect(hitlAsks).toBe(2);
  expect(listGraphRuns(root).runs).toHaveLength(2);
});
