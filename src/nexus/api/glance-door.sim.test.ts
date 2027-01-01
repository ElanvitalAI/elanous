// nexus/GLANCE-DOOR: exercise the shipped router, with only the outside world played.
import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { NoticeDoor, _setNoticeDoorForTest } from '../../notices/notice-door.js';
import { NoticeLedger } from '../../notices/notice-ledger.js';
import { setTestStateRoot } from '../paths.js';
import { createDevProxyRuntimeRef } from './admin-dev-proxy.js';
import { routeRequest, type NexusHttpServerOpts } from './http-server.js';

const root = mkdtempSync(join(tmpdir(), 'glance-door-'));
setTestStateRoot(root);
const ledger = new NoticeLedger(join(root, 'notices.sqlite'));
const door = new NoticeDoor(ledger);
_setNoticeDoorForTest(door);
const opts = { metaApi: { bearerToken: 'owner-token', noAuth: false } } as unknown as NexusHttpServerOpts;
const auth = { authorization: 'Bearer owner-token' };
const send = (path: string, init: RequestInit = {}) => routeRequest(new Request(`http://nexus.test${path}`, init), opts, {} as never, null, createDevProxyRuntimeRef());
afterEach(() => { _setNoticeDoorForTest(undefined); setTestStateRoot(null); rmSync(root, { recursive: true, force: true }); });

test('nexus/GLANCE-DOOR: selected actions, private counts and unavailable sources', async () => {
  const ids = ['status', 'ask', 'keep', 'decisions'];
  const selected = await send('/v1/actions/chosen', { method: 'POST', headers: { ...auth, 'content-type': 'application/json' }, body: JSON.stringify({ actions: ids }) });
  expect(selected?.status).toBe(200);
  for (const key of ['one', 'two']) door.happened({ key, kind: 'approval', place: 'chat:1', url: '/app/', name: 'secret-looking work title', answer: () => {} });
  expect((await send('/v1/glance'))?.status).toBe(401);
  const start = performance.now();
  const res = await send('/v1/glance', { headers: auth });
  const elapsed = performance.now() - start;
  expect(res?.status).toBe(200);
  expect(res?.headers.get('cache-control')).toBe('no-store');
  const body = await res!.json() as { waits: number; runs?: number; actions: Array<{ id: string; title: string; icon: string }>; at: number; next: number };
  expect(body.waits).toBe(2);
  expect(body.runs).toBeUndefined();
  expect(body.actions.map(a => a.id)).toEqual(ids);
  expect(Object.keys(body).sort()).toEqual(['actions', 'at', 'next', 'waits']);
  expect(body.actions.every(a => Object.keys(a).sort().join(',') === 'icon,id,title')).toBe(true);
  expect(JSON.stringify(body)).not.toContain('secret-looking');
  expect(body.next).toBeGreaterThan(body.at);
  expect(elapsed).toBeLessThan(200);
  door.over('one');
  expect((await (await send('/v1/glance', { headers: auth }))!.json()).waits).toBe(1);
  expect((await send('/v1/glance', { method: 'POST', headers: auth }))?.status).toBe(405);
  // Play an unreadable notice source, not a successful empty source.
  _setNoticeDoorForTest({ waitingForGlance: () => { throw new Error('unreadable'); } } as unknown as NoticeDoor);
  const missing = await (await send('/v1/glance', { headers: auth }))!.json();
  expect(missing).not.toHaveProperty('waits');
});
