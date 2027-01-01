// GLANCE-DOOR: exercise the shipped route with a private waiting notice.
import { strict as assert } from 'node:assert';
import { trialDoor } from '../../../notices/trial-door.js';
import { createNexusState } from '../../../nexus/state/state.js';
import { TabRegistry } from '../../../nexus/state/tab-registry.js';
import { NexusEventBus } from '../../../nexus/api/event-bus.js';
import { createDevProxyRuntimeRef } from '../../../nexus/api/admin-dev-proxy.js';
import { routeRequest } from '../../../nexus/api/http-server.js';
import { getTestStateRoot, setTestStateRoot } from '../../../nexus/paths.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GLANCE-DOOR', title: 'Private glance through the owner route',
  async run(ctx) {
    const oldRoot = getTestStateRoot();
    setTestStateRoot(ctx.universeRoot);
    const trial = trialDoor(ctx.universeRoot, { subscriptions: () => [] });
    try {
      for (const key of ['one', 'two']) trial.door.happened({ key, kind: 'approval', place: 'chat:one', url: '/app/chat/', name: 'SECRET WORK TITLE', answer: () => {} });
      const state = createNexusState({ nexusVersion: 'test', phase: 'test' });
      const eventBus = new NexusEventBus(); state.bus = eventBus;
      const opts = { state, eventBus, registry: new TabRegistry(state), metaApi: { bearerToken: 'auth', noAuth: false } } as never;
      const request = (path: string, auth: string, init: RequestInit = {}) => routeRequest(new Request(`http://127.0.0.1${path}`, { ...init, headers: { authorization: auth, 'accept-language': 'en' } }), opts, {} as never, null, createDevProxyRuntimeRef());
      const choose = (actions: unknown) => request('/v1/actions/chosen', 'Bearer auth', { method: 'POST', body: JSON.stringify({ actions }) });
      assert.equal((await request('/v1/glance', 'Bearer wrong'))?.status, 401, 'non-owner must be refused');
      assert.equal((await choose(['status', 'ask', 'keep', 'decisions']))?.status, 200, 'save selection');
      assert.equal((await choose(['status', 'ask', 'keep', 'decisions']))?.status, 200, 'repeat selection');
      assert.equal((await choose(['status', 'status']))?.status, 400, 'duplicate refused');
      assert.equal((await choose(['bad-icon-action']))?.status, 400, 'unknown action refused');
      assert.equal((await choose(Array(9).fill('status')))?.status, 400, 'more than eight refused');
      const response = await request('/v1/glance', 'Bearer auth');
      assert.equal(response?.status, 200, 'owner glance status');
      const body = await response!.json() as Record<string, unknown>;
      assert.equal(body.waits, 2, 'two waiting approvals');
      assert.equal('runs' in body, false, 'unknown running count must be absent');
      assert.equal(JSON.stringify(body).includes('SECRET WORK TITLE'), false, 'work title must not leak');
      assert.deepEqual(body.actions, [
        { id: 'status', title: 'Status', icon: 'chart.bar' },
        { id: 'ask', title: 'Ask', icon: 'questionmark.bubble' },
        { id: 'keep', title: 'Keep', icon: 'tray.and.arrow.down' },
        { id: 'decisions', title: 'Decisions', icon: 'checkmark.circle' },
      ], 'chosen action order and approved icons');
      assert.deepEqual(Object.keys(body).sort(), ['actions', 'at', 'next', 'waits']);
      assert.equal(typeof body.at, 'number');
      assert.equal((body.next as number) - (body.at as number), 60000);
      assert.equal((await choose([]))?.status, 200, 'empty selection accepted');
      const empty = await request('/v1/glance', 'Bearer auth');
      assert.deepEqual((await empty!.json() as { actions: unknown }).actions, [], 'empty selection persists');
      return { ok: true };
    } catch (error) { return { ok: false, diff: error instanceof Error ? error.message : String(error) }; }
    finally { trial.close(); setTestStateRoot(oldRoot ?? null); }
  },
}];
