// ELAN-ASK-RUN-A825D0EB-A0F2-455F-BF1A-092D5E37E062-REST-OPEN:
// Multi-computer running work list & stop through the shipped /v1/running and /v1/running/stop entry.
import { deepStrictEqual, strictEqual } from 'node:assert';
import { join } from 'node:path';
import { ExecRequestStore } from '../../../exec-requests/store.js';
import { createDevProxyRuntimeRef } from '../../../nexus/api/admin-dev-proxy.js';
import { routeRequest } from '../../../nexus/api/http-server.js';
import type { RunningWorkItem, RunningWorkSource } from '../../../nexus/api/running-work.js';
import { simWorldScenarios as existingMainScene } from './running-work-one-list.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ELAN-ASK-RUN-A825D0EB-A0F2-455F-BF1A-092D5E37E062-REST-OPEN',
  title: 'ELAN-ASK-RUN-A825D0EB-A0F2-455F-BF1A-092D5E37E062-REST-OPEN: reachable owner computers, same-owner filter, silent last time',
  async run(ctx) {
    // E1: what ELAN-ASK-RUN-A825D0EB-A0F2-455F-BF1A-092D5E37E062 has on main already stays as it is.
    const mainResult = await existingMainScene[0]!.run(ctx);
    strictEqual(mainResult.ok, true, mainResult.ok ? undefined : mainResult.reason);

    const root = join(ctx.universeRoot, `multi-running-${ctx.seed}`);
    const makeStore = (name: string) => new ExecRequestStore(join(root, name));
    const localStore = makeStore('local');
    const localItem = localStore.create('local work', undefined, 'phone');
    localItem.createdAt = '2026-12-30T08:00:00.000Z';
    localItem.seats = [{ seat: 'one', title: 'Local task', status: 'running', graphId: crypto.randomUUID(), runId: crypto.randomUUID() }];
    localItem.status = 'running';
    localStore.save(localItem);

    // Reachable peer computer of the same owner with stoppable running work.
    const peerItems = new Map<string, RunningWorkItem>([
      ['peer-job-1', {
        id: 'peer-job-1',
        kind: 'handed-over',
        title: 'Studio render',
        where: 'Studio Mac',
        since: '2026-12-30T09:00:00.000Z',
        stops: true,
        stopReason: '',
      }],
    ]);
    const peerSource: RunningWorkSource = {
      list: () => [...peerItems.values()],
      stop: async (id) => {
        if (!peerItems.has(id)) return { status: 404, body: { error: 'unknown-work' } };
        peerItems.delete(id);
        return { status: 200, body: { status: 'stopped', where: 'Studio Mac' } };
      },
    };
    const peerOpts = {
      metaApi: { bearerToken: 'owner-key', noAuth: false },
      execRequests: { store: makeStore('peer-b') },
      runningSources: [peerSource],
    } as never;

    // Different-owner and unowned computers must never be asked.
    let otherOwnerCalls = 0;
    let unownedCalls = 0;

    const localOpts = {
      metaApi: { bearerToken: 'owner-key', noAuth: false },
      execRequests: { store: localStore },
      runningComputers: {
        ownerId: 'owner-1',
        localName: 'MacBook Pro',
        computers: () => [
          {
            id: 'comp-b',
            name: 'Studio Mac',
            ownerId: 'owner-1',
            lastSeen: '2026-12-30T09:59:00.000Z',
            call: async (req: Request) => (await routeRequest(req, peerOpts, {} as never, null, createDevProxyRuntimeRef()))!,
          },
          {
            id: 'comp-c',
            name: 'Other Owner Mac',
            ownerId: 'owner-2',
            lastSeen: '2026-12-30T09:58:00.000Z',
            call: async () => {
              otherOwnerCalls += 1;
              return Response.json({ items: [{ id: 'secret-other', kind: 'handed-over', title: 'Other secret', where: 'Other Owner Mac', since: '2026-12-30T09:00:00.000Z', stops: false, stopReason: '' }] });
            },
          },
          {
            id: 'comp-u',
            name: 'Unowned Box',
            lastSeen: '2026-12-30T09:57:00.000Z',
            call: async () => {
              unownedCalls += 1;
              return Response.json({ items: [] });
            },
          },
          {
            id: 'comp-d',
            name: 'Silent Mini',
            ownerId: 'owner-1',
            lastSeen: '2026-12-30T07:30:00.000Z',
            call: async () => {
              throw new Error('ECONNREFUSED');
            },
          },
        ],
      },
    } as never;

    const authHeaders = { authorization: 'Bearer owner-key' };
    const listRes = await routeRequest(
      new Request('http://127.0.0.1/v1/running', { headers: authHeaders }),
      localOpts,
      {} as never,
      null,
      createDevProxyRuntimeRef(),
    );
    strictEqual(listRes?.status, 200);
    const listBody = await listRes!.json() as {
      items: RunningWorkItem[];
      unavailable: string[];
      silentComputers: Array<{ id: string; name: string; lastSeen: string | null }>;
    };

    // C1: Work of every reachable computer of the owner stands in the list.
    deepStrictEqual(
      listBody.items.map((item) => ({ id: item.id, where: item.where })),
      [
        { id: localItem.id, where: 'MacBook Pro' },
        { id: 'peer-job-1', where: 'Studio Mac' },
      ],
    );

    // C2: Only computers of the same owner are asked.
    strictEqual(otherOwnerCalls, 0, 'other owner computer must never be asked');
    strictEqual(unownedCalls, 0, 'unowned computer must never be asked');

    // C3: A silent computer is named with its last time.
    deepStrictEqual(listBody.silentComputers, [
      { id: 'comp-d', name: 'Silent Mini', lastSeen: '2026-12-30T07:30:00.000Z' },
    ]);

    // C1 + U1: Work on a reachable computer is stopped where it runs through the shipped entry.
    const stopRes = await routeRequest(
      new Request('http://127.0.0.1/v1/running/stop', {
        method: 'POST',
        headers: { ...authHeaders, 'content-type': 'application/json' },
        body: JSON.stringify({ id: 'peer-job-1', where: 'Studio Mac' }),
      }),
      localOpts,
      {} as never,
      null,
      createDevProxyRuntimeRef(),
    );
    strictEqual(stopRes?.status, 200);
    deepStrictEqual(await stopRes!.json(), { status: 'stopped', where: 'Studio Mac' });
    strictEqual(peerItems.size, 0, 'work must be stopped on the peer computer where it runs');

    // Stopping work on another owner's computer never asks that computer.
    const stopOther = await routeRequest(
      new Request('http://127.0.0.1/v1/running/stop', {
        method: 'POST',
        headers: { ...authHeaders, 'content-type': 'application/json' },
        body: JSON.stringify({ id: 'secret-other', where: 'Other Owner Mac' }),
      }),
      localOpts,
      {} as never,
      null,
      createDevProxyRuntimeRef(),
    );
    strictEqual(stopOther?.status, 404);
    strictEqual(otherOwnerCalls, 0, 'stop must never ask another owner computer');

    // After stopping, the list no longer shows the stopped peer work.
    const afterRes = await routeRequest(
      new Request('http://127.0.0.1/v1/running', { headers: authHeaders }),
      localOpts,
      {} as never,
      null,
      createDevProxyRuntimeRef(),
    );
    const afterBody = await afterRes!.json() as { items: RunningWorkItem[] };
    deepStrictEqual(afterBody.items.map((item) => item.id), [localItem.id]);

    ctx.recorder.event('running.multi-computer', {
      reachableCount: 2,
      silentCount: listBody.silentComputers.length,
      otherOwnerCalls,
    });
    return { ok: true };
  },
}];
