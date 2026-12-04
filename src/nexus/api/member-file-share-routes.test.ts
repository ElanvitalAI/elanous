import { describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createObjectStore } from '../../storage/object-store.js';
import { createFileMemberShareLedger } from '../../storage/member-share-ledger-file.js';
import { isPublicRoute } from './public-routes.js';
import { routeRequest, type NexusHttpServerOpts } from './http-server.js';
import { createDevProxyRuntimeRef } from './admin-dev-proxy.js';

function createStubMembersApi(tokens: Readonly<Record<string, string>>) {
  return {
    async handle(req: Request): Promise<Response | undefined> {
      const url = new URL(req.url);
      if (url.pathname !== '/v1/members/owner') return undefined;
      const auth = req.headers.get('authorization');
      const memberId = auth && auth.startsWith('Bearer ') ? tokens[auth.slice('Bearer '.length)] : undefined;
      if (!memberId) return new Response(JSON.stringify({ error: 'unauthorized' }), { status: 401 });
      return new Response(JSON.stringify({ memberId }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    },
  };
}

describe('MEMBER-FILE-SHARE-LINK-WIRE (end-to-end with elanoustest universe)', () => {
  test('public-routes allowlists only exact share-link management POSTs and mfs1_ GET tokens', () => {
    const ctx = { setupMode: false };
    expect(isPublicRoute('POST', '/v1/members/files/share-links', ctx)).toBe(true);
    expect(isPublicRoute('POST', '/v1/members/files/share-links/reissue', ctx)).toBe(true);
    expect(isPublicRoute('POST', '/v1/members/files/share-links/revoke', ctx)).toBe(true);
    expect(isPublicRoute('GET', '/v1/share-links/mfs1_abcdefghijklmnopqrstuvwxyz123456', ctx)).toBe(true);

    for (const [method, path] of [
      ['GET', '/v1/members/files/share-links'],
      ['DELETE', '/v1/members/files/share-links'],
      ['POST', '/v1/share-links/mfs1_abcdefghijklmnopqrstuvwxyz123456'],
      ['GET', '/v1/share-links/not-a-valid-token'],
      ['GET', '/v1/share-links/mfs1_abcdefghijklmnopqrstuvwxyz123456/extra'],
    ] as const) {
      expect(isPublicRoute(method, path, ctx), `${method} ${path}`).toBe(false);
    }
  });

  test('issue, download, generation-bound replacement refusal, reissue, cross-owner denial, revoke, and expiry', async () => {
    const root = mkdtempSync(join(tmpdir(), 'member-file-share-wire-'));
    try {
      const store = createObjectStore({
        provider: 'local',
        localDir: join(root, 'objects'),
        bucket: '',
        publicBucket: '',
        prefix: '',
      });
      const ledger = createFileMemberShareLedger(join(root, 'ledger'));
      let nowMs = Date.parse('2026-11-22T00:00:00.000Z');

      const ownerKey = 'members/elanoustest/private/report.txt';
      const otherKey = 'members/other-member/private/secret.txt';
      store.put(ownerKey, 'v1-elanoustest-report-content', { contentType: 'text/plain' });
      store.put(otherKey, 'other-member-private-content', { contentType: 'text/plain' });

      const devProxy = createDevProxyRuntimeRef();
      const membersApi = createStubMembersApi({
        'token-elanoustest': 'elanoustest',
        'token-other': 'other-member',
      });
      const opts = {
        metaApi: { bearerToken: 'nexus-admin-token', noAuth: false },
        membersApi,
        memberFileShare: {
          ledger,
          store,
          now: () => nowMs,
        },
      } as unknown as NexusHttpServerOpts;

      const call = async (method: string, path: string, token?: string, body?: unknown) => {
        const headers: Record<string, string> = {};
        if (token) headers.authorization = `Bearer ${token}`;
        if (body !== undefined) headers['content-type'] = 'application/json';
        const res = await routeRequest(
          new Request(`https://api.example.test${path}`, {
            method,
            headers,
            ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
          }),
          opts,
          { upgrade: () => false },
          null,
          devProxy,
        );
        if (!res) throw new Error(`no response for ${method} ${path}`);
        return res;
      };

      // 1) Anonymous cannot issue/reissue/revoke.
      expect((await call('POST', '/v1/members/files/share-links', undefined, { objectKey: ownerKey })).status).toBe(401);

      // 2) Cross-member issuance is refused (403).
      expect((await call('POST', '/v1/members/files/share-links', 'token-elanoustest', { objectKey: otherKey })).status).toBe(403);

      // 3) Owner issues generation-bound share link (201) and anonymous GET downloads exact bytes.
      const issuedRes = await call('POST', '/v1/members/files/share-links', 'token-elanoustest', {
        objectKey: ownerKey,
        ttlMs: 3600_000,
      });
      expect(issuedRes.status).toBe(201);
      const issued = await issuedRes.json() as { token: string; sharePath: string; generation: string };
      expect(issued.token.startsWith('mfs1_')).toBe(true);
      expect(issued.sharePath).toBe(`/v1/share-links/${issued.token}`);

      const dl1 = await call('GET', issued.sharePath);
      expect(dl1.status).toBe(200);
      expect(dl1.headers.get('x-content-type-options')).toBe('nosniff');
      expect(dl1.headers.get('cache-control')).toContain('no-store');
      expect(await dl1.text()).toBe('v1-elanoustest-report-content');

      // 4) Other member cannot reissue or revoke elanoustest's token (403).
      expect((await call('POST', '/v1/members/files/share-links/reissue', 'token-other', { token: issued.token })).status).toBe(403);
      expect((await call('POST', '/v1/members/files/share-links/revoke', 'token-other', { token: issued.token })).status).toBe(403);

      // 5) Owner reissues token: old token immediately superseded (410), new token downloads v1 bytes.
      const reissuedRes = await call('POST', '/v1/members/files/share-links/reissue', 'token-elanoustest', {
        token: issued.token,
        ttlMs: 3600_000,
      });
      expect(reissuedRes.status).toBe(200);
      const reissued = await reissuedRes.json() as { token: string; sharePath: string };
      expect(reissued.token).not.toBe(issued.token);
      expect((await call('GET', issued.sharePath)).status).toBe(410);
      expect(await (await call('GET', reissued.sharePath)).text()).toBe('v1-elanoustest-report-content');

      // 6) Replacing the file creates a new generation; old generation-bound token fails closed (410).
      store.put(ownerKey, 'v2-overwritten-report-content', { contentType: 'text/plain' });
      expect((await call('GET', reissued.sharePath)).status).toBe(410);

      // 7) Issuing a fresh token binds to v2, then explicit revoke invalidates it (410).
      const v2Res = await call('POST', '/v1/members/files/share-links', 'token-elanoustest', {
        objectKey: ownerKey,
        ttlMs: 3600_000,
      });
      expect(v2Res.status).toBe(201);
      const v2 = await v2Res.json() as { token: string; sharePath: string };
      expect(await (await call('GET', v2.sharePath)).text()).toBe('v2-overwritten-report-content');

      const revRes = await call('POST', '/v1/members/files/share-links/revoke', 'token-elanoustest', { token: v2.token });
      expect(revRes.status).toBe(200);
      expect((await call('GET', v2.sharePath)).status).toBe(410);

      // 8) Expired token fails closed on both GET and reissue (410).
      const expRes = await call('POST', '/v1/members/files/share-links', 'token-elanoustest', {
        objectKey: ownerKey,
        ttlMs: 1_000,
      });
      const exp = await expRes.json() as { token: string; sharePath: string };
      nowMs += 2_000;
      expect((await call('GET', exp.sharePath)).status).toBe(410);
      expect((await call('POST', '/v1/members/files/share-links/reissue', 'token-elanoustest', { token: exp.token })).status).toBe(410);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
