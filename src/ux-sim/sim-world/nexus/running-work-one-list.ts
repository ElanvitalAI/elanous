// RUNNING-WORK-ONE-LIST: the partial owner door reads the real handed-over work store.
import { deepStrictEqual, strictEqual } from 'node:assert';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { hostname } from 'node:os';
import { ExecRequestStore } from '../../../exec-requests/store.js';
import { routeRequest } from '../../../nexus/api/http-server.js';
import { createDevProxyRuntimeRef } from '../../../nexus/api/admin-dev-proxy.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'RUNNING-WORK-ONE-LIST',
  title: 'Owner sees handed-over work and named unavailable sources',
  async run(ctx) {
    const root = join(ctx.universeRoot, `running-${ctx.seed}`);
    const store = new ExecRequestStore(root);
    const item = store.create('private turn text', undefined, 'phone');
    item.createdAt = '2026-01-02T03:04:05.000Z';
    item.seats = [{ seat: 'one', title: 'Orders', status: 'running', graphId: crypto.randomUUID(), runId: crypto.randomUUID() }];
    item.status = 'running';
    store.save(item);
    const opts = { metaApi: { bearerToken: 'owner-key', noAuth: false }, execRequests: { store } } as never;
    const ask = (headers: Record<string, string>) => routeRequest(new Request('http://127.0.0.1/v1/running', { headers }), opts, {} as never, null, createDevProxyRuntimeRef());
    strictEqual((await ask({}))?.status, 401, 'unowned list must be refused');
    const response = await ask({ authorization: 'Bearer owner-key' });
    strictEqual(response?.status, 200, 'owner list must be available');
    const body = await response!.json() as { items: unknown[]; unavailable: string[] };
    deepStrictEqual(body.items, [{ id: item.id, kind: 'handed-over', title: 'Orders', where: hostname(), since: '2026-01-02T03:04:05.000Z', stops: false, stopReason: 'No safe stop is available for this work.' }]);
    deepStrictEqual(body.unavailable, ['chat turns', 'rule work', 'weaves', 'headquarters internal work']);
    // Repeat and overlap reads through the route; no read may change the stored row.
    const owner = { authorization: 'Bearer owner-key' };
    const repeated = await ask(owner);
    deepStrictEqual(await repeated!.json(), body);
    const concurrent = await Promise.all([ask(owner), ask(owner)]);
    for (const result of concurrent) deepStrictEqual(await result!.json(), body);
    strictEqual(JSON.stringify(body).includes('private turn text'), false, 'the request text must not be returned');
    const stop = (id: string, headers: Record<string, string> = owner) => routeRequest(new Request('http://127.0.0.1/v1/running/stop', {
      method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify({ id }),
    }), opts, {} as never, null, createDevProxyRuntimeRef());
    strictEqual((await stop(item.id, {}))?.status, 401, 'stop requires the owner key');
    deepStrictEqual(await (await stop(item.id))!.json(), { status: 'unsupported', reason: 'No safe stop is available for this work.' });
    strictEqual((await stop(crypto.randomUUID()))?.status, 404, 'unknown work must not be called finished');
    item.status = 'done';
    store.save(item);
    deepStrictEqual(await (await stop(item.id))!.json(), { status: 'already-ended' });
    const finished = await ask(owner);
    deepStrictEqual((await finished!.json() as { items: unknown[] }).items, [], 'finished work is not running');
    item.status = 'running';
    store.save(item);
    // A broken store is not reported as an empty, healthy source.
    const broken = join(root, 'broken');
    mkdirSync(broken, { recursive: true });
    writeFileSync(join(broken, 'exec-requests'), 'not a directory');
    const failedOpts = { metaApi: { bearerToken: 'owner-key', noAuth: false }, execRequests: { store: new ExecRequestStore(broken) } } as never;
    const failed = await routeRequest(new Request('http://127.0.0.1/v1/running', { headers: { authorization: 'Bearer owner-key' } }), failedOpts, {} as never, null, createDevProxyRuntimeRef());
    const failedBody = await failed!.json() as { unavailable: string[] };
    deepStrictEqual(failedBody.unavailable, ['chat turns', 'rule work', 'weaves', 'headquarters internal work', 'handed-over work']);
    // A cut during a save leaves a temporary file, not a second or missing row.
    writeFileSync(join(store.dir, `${item.id}.${crypto.randomUUID()}.tmp`), '{');
    const afterCut = await ask(owner);
    deepStrictEqual(await afterCut!.json(), body);
    // An unknown status is not an empty, healthy list either.
    writeFileSync(join(store.dir, `${item.id}.json`), JSON.stringify({ ...item, status: 'unknown' }));
    const unknown = await ask(owner);
    const unknownBody = await unknown!.json() as { items: unknown[]; unavailable: string[] };
    deepStrictEqual(unknownBody.items, []);
    strictEqual(unknownBody.unavailable.includes('handed-over work'), true, 'unknown status must name the failed source');
    strictEqual((await stop(item.id))?.status, 503, 'unknown status is not a successful stop');
    // A corrupt durable record must fail its source instead of reporting zero work.
    writeFileSync(join(store.dir, `${item.id}.json`), '{');
    const corrupt = await ask(owner);
    const corruptBody = await corrupt!.json() as { items: unknown[]; unavailable: string[] };
    deepStrictEqual(corruptBody.items, []);
    strictEqual(corruptBody.unavailable.includes('handed-over work'), true, 'broken record must name the failed source');
    ctx.recorder.event('running.partial', { handedOver: 1, failedSources: failedBody.unavailable.length });
    return { ok: true };
  },
}];
