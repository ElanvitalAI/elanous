import { expect, test } from 'bun:test';
import { routeRequest } from './http-server.js';
import { createDevProxyRuntimeRef } from './admin-dev-proxy.js';

const opts = { metaApi: { bearerToken: 'owner-token' }, peerWhois: async () => ({ Node: { User: 1 } }) } as unknown as Parameters<typeof routeRequest>[1];

test('only the dedicated HTTP Serve listener can vouch for a login header', async () => {
  for (const peer of ['127.0.0.1', '100.64.1.2', '192.0.2.12']) {
    for (const path of ['/hq/q', '/hq/q/stats', '/hq/mail/stream', '/v1/ops-board/notices']) {
      const req = new Request(`http://nexus.test.ts.net${path}?seat=HAND-07&a=work&a=claim&a=C-1`, {
        headers: {
          authorization: 'Bearer owner-token',
          'tailscale-user-login': 'operator@example.test',
          'sec-fetch-site': 'same-origin',
        },
      });
      const response = await routeRequest(req, opts,
        { requestIP: () => ({ address: peer }) } as unknown as Parameters<typeof routeRequest>[2],
        null, createDevProxyRuntimeRef());
      expect(response?.status).toBe(403);
    }
  }
});
