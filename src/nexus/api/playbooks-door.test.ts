// The hidden recipe tab was missing at the real headquarters (12-27): its door asked for a proxy setting that is off there, while the page
// around it asks for the owner's credential. This walks the shipped server entrance, with that setting off, as it stands there.
import { expect, test } from 'bun:test';
import type { PlaybookRunner } from '../../kit/test-playbooks/runner.js';
import { createDevProxyRuntimeRef } from './admin-dev-proxy.js';
import { routeRequest, type NexusHttpServerOpts } from './http-server.js';

const asked: string[] = [];
const runner = { listRuns: () => { asked.push('runs'); return []; } } as unknown as PlaybookRunner;
const ask = (headers: Record<string, string>, federation: boolean, noAuth = false) => routeRequest(
  new Request('http://nexus.test/v1/playbooks/runs', { headers }),
  { metaApi: { bearerToken: 'owner-token', noAuth }, testPlaybooks: { runner, federation } } as unknown as NexusHttpServerOpts,
  {} as never, null, createDevProxyRuntimeRef());

test('the owner of the headquarters reaches the recipes without any other setting', async () => {
  const answer = await ask({ authorization: 'Bearer owner-token' }, true);
  expect(answer?.status).toBe(200);
  expect(asked).toEqual(['runs']);
});

test('no credential, a wrong one, an open server and a customer PC get the answer of a door that does not exist', async () => {
  asked.length = 0;
  for (const answer of [await ask({}, true), await ask({ authorization: 'Bearer wrong' }, true), await ask({}, true, true), await ask({ authorization: 'Bearer owner-token' }, false)]) {
    expect(answer?.status).toBe(404);
    expect(await answer?.text()).toBe('');
  }
  expect(asked).toEqual([]);
});
