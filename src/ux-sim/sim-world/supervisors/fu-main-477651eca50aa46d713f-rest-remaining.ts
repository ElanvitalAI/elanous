import assert from 'node:assert/strict';
import type { UnifiedUsageReport } from '../../../budget/types.js';
import { createNexusState } from '../../../nexus/state/state.js';
import { TabRegistry } from '../../../nexus/state/tab-registry.js';
import { createDevProxyRuntimeRef } from '../../../nexus/api/admin-dev-proxy.js';
import { NexusEventBus } from '../../../nexus/api/event-bus.js';
import { routeRequest } from '../../../nexus/api/http-server.js';
import { createUsageHandler } from '../../../nexus/api/usage-api.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FU-MAIN-477651ECA50AA46D713F-REST-REMAINING',
  title: 'Concurrent usage requests receive the same collected answer',
  async run(ctx) {
    try {
      let calls = 0, appRoutes = 0;
      let release!: (report: UnifiedUsageReport) => void;
      const handler = createUsageHandler(() => {
        calls++;
        return new Promise<UnifiedUsageReport>(resolve => { release = resolve; });
      }, () => 1000);
      const state = createNexusState({ nexusVersion: 'test', phase: 'test' });
      const opts = {
        state, registry: new TabRegistry(state), eventBus: new NexusEventBus(),
        metaApi: { bearerToken: 'owner-token', noAuth: false },
        appHost: { handle: () => undefined } as never,
        appRoutes: [() => { appRoutes++; return undefined; }], usageHandler: handler,
      };
      const server = { requestIP: () => ({ address: '203.0.113.1' }) } as never;
      const send = () => routeRequest(new Request('http://localhost/v1/usage', {
        headers: { authorization: 'Bearer owner-token', 'sec-fetch-site': 'cross-site' },
      }), opts, server, null, createDevProxyRuntimeRef());
      const first = send(), second = send();
      await Bun.sleep(0);
      assert.equal(calls, 1, 'both requests must share the pending collection');
      assert.equal(appRoutes, 0, 'usage must bypass app routes');
      release({ accountCounts: { codex: 0, grok: 0, openrouter: 0 }, rows: [] });
      const [a, b] = await Promise.all([first, second]);
      assert.equal(a?.status, 200);
      assert.equal(b?.status, 200);
      assert.notEqual(a, b, 'each request needs its own readable response');
      const expected = { ok: true, accountCounts: { codex: 0, grok: 0, openrouter: 0 }, rows: [] };
      assert.deepEqual(await a!.json(), expected);
      assert.deepEqual(await b!.json(), expected);
      const cached = await send();
      assert.deepEqual(await cached!.json(), expected);
      assert.equal(calls, 1, 'later request should use the cached answer');
      ctx.recorder.event('usage.shared-collection', { calls, responses: 2, appRoutes });
      return { ok: true };
    } catch (error) {
      return simWorldFailure(`usage shared collection: ${String(error)}`);
    }
  },
}];
