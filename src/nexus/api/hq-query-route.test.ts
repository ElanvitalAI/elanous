// HQ-QUERY-GATE — the nexus route: `/hq/q` is outside `/v1/` (no bearer) and keeps the ops-board peer rule. Literal expectations.
import { expect, test } from 'bun:test';
import { routeRequest } from './http-server.js';
import { createDevProxyRuntimeRef } from './admin-dev-proxy.js';

const opts = { metaApi: { bearerToken: 'owner-token' } } as Parameters<typeof routeRequest>[1];
const run = (url: string, peer: string) => routeRequest(new Request(url), opts,
  { requestIP: () => ({ address: peer }) } as unknown as Parameters<typeof routeRequest>[2], null, createDevProxyRuntimeRef());

test('a tailnet peer through tailscale serve reaches the gate without a bearer · a write is sent back to the CLI (400)', async () => {
  const r = await run('http://mshq.tail00000.ts.net:31415/hq/q?seat=HAND-07&a=work&a=claim&a=C-1', '127.0.0.1');
  expect(r?.status).toBe(400);
  expect(await r?.text()).toBe('not a gate query: work claim\n');
});

test('a LAN peer or a foreign Host is refused (403)', async () => {
  expect((await run('http://mshq.tail00000.ts.net:31415/hq/q?seat=HAND-07&a=work&a=next', '192.168.0.12'))?.status).toBe(403);
  expect((await run('http://evil.example.com/hq/q?seat=HAND-07&a=work&a=next', '127.0.0.1'))?.status).toBe(403);
});
