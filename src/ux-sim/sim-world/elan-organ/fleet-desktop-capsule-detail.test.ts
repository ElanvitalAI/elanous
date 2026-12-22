import { routeRequest } from '../../../nexus/api/http-server.js';
import { createNexusState } from '../../../nexus/state/state.js';
import { TabRegistry } from '../../../nexus/state/tab-registry.js';
import { NexusEventBus } from '../../../nexus/api/event-bus.js';
import { WorkerRegistryStore } from '../../../nexus/worker-registry/store.js';
import { test, expect } from 'bun:test';
import { simWorldScenarios } from './fleet-desktop-capsule-detail.js';
import { handleCapsuleDetail } from '../../../nexus/api/desktop-capsule-detail.js';
for (const scene of simWorldScenarios) test(scene.id, async () => {
  expect(await scene.run({ recorder: { event() {} } } as unknown as Parameters<typeof scene.run>[0])).toEqual({ ok: true });
});
test('detail distinguishes denied, missing source and source failure without leaking errors', async () => {
  const req = new Request('http://device/v1/desktop/capsule-detail?id=fixture');
  expect(handleCapsuleDetail(req, false, () => { throw new Error('must not read'); }).status).toBe(401);
  expect(handleCapsuleDetail(req, true).status).toBe(503);
  const response = handleCapsuleDetail(req, true, () => { throw new Error('sensitive fixture'); });
  expect(response.status).toBe(503);
  expect(await response.text()).not.toContain('sensitive fixture');
  expect(handleCapsuleDetail(new Request(req.url, { method: 'POST' }), true).status).toBe(405);
});

test('production HTTP door rejects non-owner access before reading receipts; legacy isolation stays unknown', async () => {
  const store = new WorkerRegistryStore(':memory:');
  const worker = store.registerWorker({ id: 'fixture', kind: 'inline-agent', isolation: 'inline-isolated' });
  const state = createNexusState({ nexusVersion: 'test', phase: 'test' });
  let reads = 0;
  const opts = { state, registry: new TabRegistry(state), eventBus: new NexusEventBus(),
    metaApi: { bearerToken: 'fixture-owner', noAuth: false },
    capsuleDetailSource: () => { reads++; return { worker, events: [] }; } };
  const request = (headers = {}) => new Request('http://device/v1/desktop/capsule-detail?id=fixture', { headers });
  try {
    expect((await routeRequest(request(), opts, {} as never, null, {} as never))?.status).toBe(401);
    expect((await routeRequest(request(), { ...opts, metaApi: { noAuth: true } }, {} as never, null, {} as never))?.status).toBe(401);
    expect(reads).toBe(0);
    const response = await routeRequest(request({ authorization: 'Bearer fixture-owner' }), opts, {} as never, null, {} as never);
    expect(await response!.json()).toMatchObject({ status: 'present', layer: null, isolation: 'inline-isolated' });
    expect(reads).toBe(1);
  } finally { store.close(); }
});
