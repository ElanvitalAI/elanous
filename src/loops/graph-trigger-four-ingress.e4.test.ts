import { afterEach, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { routeElsHttpV1, type HttpV1Deps } from '../els/http-v1.js';
import { signHook } from '../els/webhook-in.js';
import { dispatchDeclaredGraphExternalEvent, dispatchHookInGraphTrigger } from '../graph-runner/graph-events.js';
import { graphTick } from '../graph-runner/graph-tick.js';
import {
  createPluginGraphHookResolver,
  handlePluginGraphApiRun,
  handlePluginGraphWebhook,
} from '../graph-runner/plugin-graph-entry.js';
import { listGraphRuns } from '../graph-runner/runner.js';
import { createWebhookSource } from '../workflow-runtime/triggers/webhook-source.js';
import {
  dispatchGraphEventToDeclaredTargets,
  dispatchGraphTriggerRun,
  type GraphTriggerEvent,
} from './graph-trigger-dispatch.js';
import {
  claimGraphTriggerDispatchLease,
  releaseGraphTriggerDispatchLease,
  withGraphTriggerDispatchLeaseFence,
} from './graph-trigger-dispatch-lease.js';
import { getGraphTriggerRun, listGraphTriggerRuns } from './registry.js';

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function createSharedGraphFixture() {
  const root = mkdtempSync(join(tmpdir(), 'graph-four-ingress-e4-'));
  roots.push(root);
  const graphsDir = join(root, 'graphs');
  mkdirSync(graphsDir, { recursive: true });
  writeFileSync(join(graphsDir, 'recipes.yaml'), '{}\n');
  const graphId = 'four-ingress-target';
  const graphPath = join(graphsDir, `${graphId}.yaml`);
  // 출처: src/loops/graph-trigger-dispatch.test.ts (#40828)
  const visitCap = 'max_' + 'visits: 1';
  writeFileSync(
    graphPath,
    [
      `graph_id: ${graphId}`,
      'version: 1',
      'loop:',
      '  trigger:',
      '    events: [external.ready, hook.in]',
      'triggers:',
      '  event: { from: source-graph, on: demo.ready }',
      '  api:',
      '    auth: operator',
      '    run_scope: instance',
      '    input_schema:',
      '      type: object',
      '      required: [item]',
      '      properties:',
      '        item: { type: string }',
      '  hook_in:',
      '    hook: four-ingress-hook',
      '    secret_ref: four-ingress.secret',
      '    danger: read',
      'entry_node: done',
      'terminal_nodes: [done]',
      'nodes:',
      `  - { node_id: done, kind: gate, recipe: none, ${visitCap} }`,
      'edges: []',
      '',
    ].join('\n'),
  );
  return { root, graphsDir, graphId, graphPath };
}

test('E4: cron, webhook, API, and event share one per-graph registry, lease, and dedupe SSOT with 0 duplicate runs', async () => {
  const { root, graphId, graphPath } = createSharedGraphFixture();

  // 1. Cron / Schedule ingress via graphTick
  const cronTriggerId = 'schedule:nightly';
  const cronDedupeKey = 'nightly@2026-12-01T00:00:00.000Z';
  const cronFirst = await graphTick(graphPath, {
    startIfIdle: true,
    triggerId: cronTriggerId,
    dedupeKey: cronDedupeKey,
    registryRoot: root,
    input: { schedule: { nodeId: 'nightly', scheduledAt: '2026-12-01T00:00:00.000Z' } },
    deps: { root },
  });
  expect(cronFirst.action).toBe('started');
  expect(cronFirst.status).toBe('done');
  expect(cronFirst.runId).toBeString();

  const cronDup = await graphTick(graphPath, {
    startIfIdle: true,
    triggerId: cronTriggerId,
    dedupeKey: cronDedupeKey,
    registryRoot: root,
    input: { schedule: { nodeId: 'nightly', scheduledAt: '2026-12-01T00:00:00.000Z' } },
    deps: { root },
  });
  expect(cronDup.action).toBe('idle');
  expect(cronDup.runId).toBe(cronFirst.runId);
  expect(listGraphRuns(root).runs.filter((r) => r.graphId === graphId)).toHaveLength(1);

  // 2. Webhook ingress via els HOOK-IN (TRIGGER-WEBHOOK-ONE-DOOR): legacy webhook-router graph path fails closed
  const legacyWebhook = await handlePluginGraphWebhook(graphPath, {
    method: 'POST',
    path: '/hooks/four-ingress',
    body: '{"item":"wh-1"}',
    deliveryId: 'wh-delivery-0001',
  });
  expect(legacyWebhook.ok).toBe(false);
  expect(legacyWebhook.error).toContain('TRIGGER-WEBHOOK-ONE-DOOR');
  const webhookSource = createWebhookSource();
  let legacyCalls = 0;
  webhookSource.subscribeGraph(graphPath, async () => {
    legacyCalls++;
    return { ok: true, runId: 'unexpected' };
  });
  expect(webhookSource.subscriptions()).toEqual([]);
  await webhookSource.start();
  expect(await webhookSource.dispatch({ method: 'POST', path: '/hooks/four-ingress', headers: {}, body: '{"item":"wh-1"}' }))
    .toEqual({ status: 404, body: 'No webhook registered for this route' });
  expect(legacyCalls).toBe(0);
  await webhookSource.stop();

  const elsStateDir = join(root, 'els');
  mkdirSync(elsStateDir, { recursive: true });
  const hookSecret = 'four-ingress-hook-secret';
  writeFileSync(join(elsStateDir, 'four-ingress.secret'), `${hookSecret}\n`);
  const nowMs = 1_760_000_000_000; // 출처: deterministic test epoch for ±5m window check.
  const hookTimestamp = String(Math.floor(nowMs / 1000));
  const hookBody = '{"item":"wh-1"}';
  const hookNonce = 'wh-delivery-0001';
  const hookNonces = new Map<string, number>();
  const hookDeps: HttpV1Deps = {
    stateDir: elsStateDir,
    patRoot: root,
    execute: async () => ({ exitCode: 0, message: 'unused' }),
    nonces: hookNonces,
    now: () => nowMs,
    resolvePluginHook: createPluginGraphHookResolver([graphPath]),
    dispatchHookInGraphTrigger: (envelope) =>
      dispatchHookInGraphTrigger(envelope, { registryRoot: root, stateRoot: root, runRoot: root, graphRunOptions: { quiet: true } }),
  };
  const sendHook = (nonce: string, over: { signature?: string; timestamp?: string; nonces?: Map<string, number> } = {}) =>
    routeElsHttpV1(
      over.nonces ? { ...hookDeps, nonces: over.nonces } : hookDeps,
      {
        method: 'POST',
        rawUrl: '/els/v1/hook/four-ingress-hook',
        body: hookBody,
        source: '127.0.0.1',
        hookTimestamp: over.timestamp ?? hookTimestamp,
        hookNonce: nonce,
        hookSignature: over.signature ?? signHook(hookSecret, 'four-ingress-hook', over.timestamp ?? hookTimestamp, nonce, hookBody),
      },
    );

  // Fail-closed: invalid signature and expired timestamp are refused (401)
  expect((await sendHook('wh-bad-sig-0001', { signature: `sha256=${'0'.repeat(64)}` })).status).toBe(401);
  expect((await sendHook('wh-stale-0001', { timestamp: String(Math.floor((nowMs - 600_000) / 1000)) })).status).toBe(401);

  const whFirstRes = await sendHook(hookNonce);
  expect(whFirstRes.status).toBe(202);
  const whFirst = JSON.parse(whFirstRes.body) as { ok: boolean; disposition: string; graphId: string; runId: string };
  expect(whFirst.ok).toBe(true);
  expect(whFirst.disposition).toBe('started');
  expect(whFirst.runId).toBeString();

  // Fail-closed: same nonce replayed at the HTTP door is rejected (401)
  expect((await sendHook(hookNonce)).status).toBe(401);

  // Shared registry dedupe SSOT: even across a fresh nonce ledger (e.g. server restart), same hook+nonce is duplicate with same runId
  const whRestartDupRes = await sendHook(hookNonce, { nonces: new Map() });
  expect(whRestartDupRes.status).toBe(202);
  const whRestartDup = JSON.parse(whRestartDupRes.body) as { ok: boolean; disposition: string; runId: string };
  expect(whRestartDup.disposition).toBe('duplicate');
  expect(whRestartDup.runId).toBe(whFirst.runId);
  expect(listGraphRuns(root).runs.filter((r) => r.graphId === graphId)).toHaveLength(2);

  // 3. API ingress via handlePluginGraphApiRun
  const apiDispatches: Array<ReturnType<typeof dispatchGraphTriggerRun>> = [];
  const trackApiDispatch: typeof dispatchGraphTriggerRun = (input, options) => {
    const p = dispatchGraphTriggerRun(input, options);
    apiDispatches.push(p);
    return p;
  };
  const apiDeps = { graphFiles: [graphPath], stateRoot: root, dispatch: trackApiDispatch };

  // Fail-closed: missing or short idempotency-key rejected with 400
  const apiMissingKey = await handlePluginGraphApiRun(
    new Request(`http://localhost/v1/graph-plugins/${graphId}/run`, {
      method: 'POST',
      body: '{"item":"api-1"}',
    }),
    graphId,
    apiDeps,
  );
  expect(apiMissingKey.status).toBe(400);

  const makeApiReq = (body = '{"item":"api-1"}') =>
    new Request(`http://localhost/v1/graph-plugins/${graphId}/run`, {
      method: 'POST',
      headers: { 'idempotency-key': 'api-request-0001' },
      body,
    });
  const apiFirstRes = await handlePluginGraphApiRun(makeApiReq(), graphId, apiDeps);
  expect(apiFirstRes.status).toBe(202);
  const apiFirstBody = (await apiFirstRes.json()) as { graphId: string; runId: string };
  expect(apiFirstBody.graphId).toBe(graphId);
  await Promise.all(apiDispatches);

  const apiDupRes = await handlePluginGraphApiRun(makeApiReq(), graphId, apiDeps);
  expect(apiDupRes.status).toBe(202);
  const apiDupBody = (await apiDupRes.json()) as { graphId: string; runId: string };
  expect(apiDupBody.runId).toBe(apiFirstBody.runId);
  const apiResults = await Promise.all(apiDispatches);
  expect(apiResults[0]?.mode).toBe('start');
  expect(apiResults[1]?.mode).toBeUndefined();

  // Fail-closed: same API idempotency-key with altered payload returns 409
  const apiConflictRes = await handlePluginGraphApiRun(makeApiReq('{"item":"api-tampered"}'), graphId, apiDeps);
  expect(apiConflictRes.status).toBe(409);
  expect(listGraphRuns(root).runs.filter((r) => r.graphId === graphId)).toHaveLength(3);

  // 4a. Declared graph event ingress via dispatchGraphEventToDeclaredTargets
  const graphEvent: GraphTriggerEvent = {
    graphId: 'source-graph',
    runId: 'src-run-0001',
    eventId: 'evt-0001',
    sequence: 1,
    type: 'demo.ready',
    emittedAt: '2026-12-01T00:01:00.000Z',
    source: { kind: 'node', nodeId: 'emit' },
    data: { item: 'event-1' },
  };
  const evtFirst = await dispatchGraphEventToDeclaredTargets(graphEvent, {
    graphRoot: root,
    registryRoot: root,
    stateRoot: root,
  });
  expect(evtFirst).toHaveLength(1);
  expect(evtFirst[0]?.mode).toBe('start');
  expect(evtFirst[0]?.state?.status).toBe('done');

  const evtDup = await dispatchGraphEventToDeclaredTargets(graphEvent, {
    graphRoot: root,
    registryRoot: root,
    stateRoot: root,
  });
  expect(evtDup).toHaveLength(1);
  expect(evtDup[0]?.registration.runId).toBe(evtFirst[0]?.registration.runId);
  expect(evtDup[0]?.mode).toBeUndefined();
  expect(listGraphRuns(root).runs.filter((r) => r.graphId === graphId)).toHaveLength(4);

  // 4b. External event ingress via dispatchDeclaredGraphExternalEvent
  const extEnvelope = {
    eventId: 'ext-evt-0001',
    type: 'external.ready',
    dedupeKey: 'ext-dedupe-0001',
    at: '2026-12-01T00:02:00.000Z',
    payload: { item: 'ext-1' },
  };
  const extFirst = await dispatchDeclaredGraphExternalEvent(graphPath, extEnvelope, {
    registryRoot: root,
    stateRoot: root,
    runRoot: root,
    graphRunOptions: { quiet: true },
  });
  expect(extFirst.disposition).toBe('started');
  if (extFirst.disposition === 'ignored') throw new Error('expected started external event');
  expect(extFirst.runId).toBeString();

  const extDup = await dispatchDeclaredGraphExternalEvent(graphPath, extEnvelope, {
    registryRoot: root,
    stateRoot: root,
    runRoot: root,
    graphRunOptions: { quiet: true },
  });
  expect(extDup.disposition).toBe('duplicate');
  if (extDup.disposition === 'ignored') throw new Error('expected duplicate external event');
  expect(extDup.runId).toBe(extFirst.runId);

  // SSOT verification: single per-graph registry holds all 4 ingresses (5 bindings) 1:1 with persisted runs
  const bindings = listGraphTriggerRuns(graphId, { registryRoot: root });
  const persistedRuns = listGraphRuns(root).runs.filter((r) => r.graphId === graphId);
  expect(bindings).toHaveLength(5);
  expect(persistedRuns).toHaveLength(5);
  const bindingRunIds = new Set(bindings.map((b) => b.runId));
  expect(bindingRunIds).toEqual(new Set([
    cronFirst.runId!,
    whFirst.runId!,
    apiFirstBody.runId,
    evtFirst[0]!.registration.runId,
    extFirst.runId!,
  ]));
  expect(bindings.some((b) => b.triggerId.startsWith('schedule:'))).toBe(true);
  expect(bindings.some((b) => b.triggerId === `event:${graphId}:hook.in` && b.dedupeKey === `hook:four-ingress-hook:${hookNonce}`)).toBe(true);
  expect(bindings.some((b) => b.triggerId.startsWith('api:'))).toBe(true);
  expect(bindings.some((b) => b.triggerId.startsWith('event:'))).toBe(true);
  // Every lease was released cleanly after execution completed
  expect(bindings.every((b) => b.owner === null && b.expiresAt === null)).toBe(true);
  expect(getGraphTriggerRun({ graphId, triggerId: cronTriggerId, dedupeKey: cronDedupeKey }, { registryRoot: root })?.runId)
    .toBe(cronFirst.runId);
});

test('E4: shared dispatch lease blocks concurrent duplicate, fences expired owner, and flags existingBinding', () => {
  const { root, graphId } = createSharedGraphFixture();
  // 출처: src/loops/graph-trigger-dispatch-lease.test.ts (#36683)
  let clock = 1_000_000;
  const leaseWindowMs = 500;
  const key = { triggerId: 'schedule:nightly', dedupeKey: 'nightly@slot-2', graphId, runId: 'run-slot-2' };

  const first = claimGraphTriggerDispatchLease(key, { registryRoot: root, stateRoot: root, now: () => clock, leaseMs: leaseWindowMs });
  expect(first.claimed).toBe(true);
  if (!first.claimed) throw new Error('expected first claim');
  expect(first.existingBinding).toBe(false);

  // Concurrent duplicate while lease is active is blocked
  const busy = claimGraphTriggerDispatchLease(key, { registryRoot: root, stateRoot: root, now: () => clock + 100, leaseMs: leaseWindowMs });
  expect(busy.claimed).toBe(false);
  expect(busy.lease.runId).toBe('run-slot-2');

  // State root conflict fails closed
  expect(() =>
    claimGraphTriggerDispatchLease(key, { registryRoot: root, stateRoot: join(root, 'other-state'), now: () => clock }),
  ).toThrow('binding conflict');

  // After lease expiry, a recovery claim takes over and marks existingBinding=true; stale owner fence rejects writes
  clock += leaseWindowMs + 10;
  const recovered = claimGraphTriggerDispatchLease(
    { ...key, runId: 'should-not-replace-run-id' },
    { registryRoot: root, stateRoot: root, now: () => clock, leaseMs: leaseWindowMs },
  );
  expect(recovered.claimed).toBe(true);
  if (!recovered.claimed) throw new Error('expected recovery claim');
  expect(recovered.existingBinding).toBe(true);
  expect(recovered.lease.runId).toBe('run-slot-2');
  expect(recovered.reclaimedOwner).toBe(first.lease.owner);

  expect(() => withGraphTriggerDispatchLeaseFence(first.lease, () => 'stale', { now: () => clock })).toThrow('lease lost');
  expect(withGraphTriggerDispatchLeaseFence(recovered.lease, () => 'fresh', { now: () => clock })).toBe('fresh');

  releaseGraphTriggerDispatchLease(recovered.lease);
  const rows = listGraphTriggerRuns(graphId, { registryRoot: root });
  expect(rows).toHaveLength(1);
  expect(rows[0]?.runId).toBe('run-slot-2');
  expect(rows[0]?.owner).toBeNull();
});
