// Owner-only fleet queries through the shipped running-work route.
import { deepStrictEqual, strictEqual } from 'node:assert';
import { join } from 'node:path';
import { ExecRequestStore } from '../../../exec-requests/store.js';
import { createDevProxyRuntimeRef } from '../../../nexus/api/admin-dev-proxy.js';
import { routeRequest } from '../../../nexus/api/http-server.js';
import { simWorldScenarios as mainScene } from './running-work-one-list.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'OWNER-ONLY-REST-OPEN',
  title: "Only the owner's computers are queried",
  async run(ctx) {
    const main = await mainScene[0]!.run(ctx);
    strictEqual(main.ok, true);
    const calls: string[] = [];
    const computers = [
      { id: 'a', name: 'Owner laptop', ownerId: 'alice' },
      { id: 'b', name: 'Owner desktop', ownerId: 'alice' },
      { id: 'c', name: 'Other laptop', ownerId: 'bob' },
      { id: 'd', name: 'Unowned' },
    ].map(computer => ({ ...computer, call: async () => {
      calls.push(computer.id);
      return Response.json({ items: [{ id: `work-${computer.id}`, where: computer.name }] });
    } }));
    const store = new ExecRequestStore(join(ctx.universeRoot, 'owner-only'));
    const opts = { metaApi: { bearerToken: 'owner-key', noAuth: false }, execRequests: { store },
      runningComputers: { ownerId: 'alice', computers: () => computers } } as never;
    const ask = () => routeRequest(new Request('http://127.0.0.1/v1/running', {
      headers: { authorization: 'Bearer owner-key' },
    }), opts, {} as never, null, createDevProxyRuntimeRef());
    const response = await ask();
    strictEqual(response?.status, 200);
    const body = await response!.json() as { items: Array<{ id: string }>; silentComputers: unknown[] };
    deepStrictEqual(body.items.map(item => item.id).sort(), ['work-a', 'work-b']);
    deepStrictEqual(calls.sort(), ['a', 'b']);
    deepStrictEqual(body.silentComputers, []);
    ctx.recorder.event('running.owner-only', { calls });
    return { ok: true };
  },
}];
