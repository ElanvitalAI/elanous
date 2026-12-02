import { describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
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

describe('MEMBER-SCRAP-FOLDER-PUBLIC-ROUTE (through routeRequest auth gate)', () => {
  test('anonymous requests get 401, signed-in member manages folders/scraps, and other members are isolated', async () => {
    const instanceRoot = mkdtempSync(join(tmpdir(), 'member-scrap-folder-public-'));
    try {
      const membersApi = createStubMembersApi({
        'member-alice-token': 'mem-alice',
        'member-bob-token': 'mem-bob',
      });
      const devProxy = createDevProxyRuntimeRef();
      const opts = {
        metaApi: { bearerToken: 'nexus-admin-token', noAuth: false },
        membersApi,
        scraps: {
          instanceRoot,
          extractors: {
            web: async () => ({ title: 'Stub', body: 'Stub body' }),
          },
          now: () => new Date('2026-11-18T10:00:00.000Z'),
        },
      } as unknown as NexusHttpServerOpts;

      const call = async (method: string, path: string, token?: string, body?: unknown, extraHeaders?: Record<string, string>) => {
        const headers: Record<string, string> = { ...(extraHeaders ?? {}) };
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

      // 1) Anonymous requests pass public-route allowlist and are rejected with 401 by self-verified handler (never 403/500/200).
      expect((await call('GET', '/v1/scrap-folders')).status).toBe(401);
      expect((await call('POST', '/v1/scrap-folders', undefined, { name: 'Math' })).status).toBe(401);
      expect((await call('PATCH', '/v1/scrap-folders/11111111-1111-4111-8111-111111111111', undefined, { name: 'Renamed' })).status).toBe(401);
      expect((await call('PATCH', '/v1/scraps/0123456789abcdef/folder', undefined, { folderId: null })).status).toBe(401);
      expect((await call('PATCH', '/v1/scraps/0123456789abcdef/class-date', undefined, { classDate: '2026-11-18' })).status).toBe(401);

      // 2) Member Alice creates a folder, renames it, creates a scrap, moves it into the folder, and updates class-date.
      const createdFolderRes = await call('POST', '/v1/scrap-folders', 'member-alice-token', { name: 'Physics' });
      expect(createdFolderRes.status).toBe(201);
      const folder = await createdFolderRes.json() as { id: string; name: string };
      expect(folder.name).toBe('Physics');

      const renamedRes = await call('PATCH', `/v1/scrap-folders/${folder.id}`, 'member-alice-token', { name: 'Physics 101' });
      expect(renamedRes.status).toBe(200);
      expect((await renamedRes.json() as { name: string }).name).toBe('Physics 101');

      const createdScrapRes = await call(
        'POST',
        '/v1/scraps',
        'member-alice-token',
        {
          kind: 'voice',
          source: 'pwa',
          raw: {
            mediaRef: 'scraps/voice-note-001',
            transcript: 'Wave mechanics note',
          },
        },
        { 'idempotency-key': 'scrap-folder-route-test-0001' },
      );
      expect(createdScrapRes.status).toBe(201);
      const scrap = await createdScrapRes.json() as { id: string };

      const movedRes = await call('PATCH', `/v1/scraps/${scrap.id}/folder`, 'member-alice-token', { folderId: folder.id });
      expect(movedRes.status).toBe(200);

      const datedRes = await call('PATCH', `/v1/scraps/${scrap.id}/class-date`, 'member-alice-token', { classDate: '2026-11-18' });
      expect(datedRes.status).toBe(200);

      const listAliceRes = await call('GET', '/v1/scrap-folders', 'member-alice-token');
      expect(listAliceRes.status).toBe(200);
      expect((await listAliceRes.json() as { folders: Array<{ id: string }> }).folders.map((f) => f.id)).toEqual([folder.id]);

      // 3) Member Bob cannot list, rename, or attach to Alice's folder or update Alice's scrap.
      const listBobRes = await call('GET', '/v1/scrap-folders', 'member-bob-token');
      expect(listBobRes.status).toBe(200);
      expect((await listBobRes.json() as { folders: unknown[] }).folders).toEqual([]);

      expect((await call('PATCH', `/v1/scrap-folders/${folder.id}`, 'member-bob-token', { name: 'Stolen' })).status).toBe(404);
      expect((await call('PATCH', `/v1/scraps/${scrap.id}/folder`, 'member-bob-token', { folderId: null })).status).toBe(404);
      expect((await call('PATCH', `/v1/scraps/${scrap.id}/class-date`, 'member-bob-token', { classDate: '2026-11-19' })).status).toBe(404);
    } finally {
      rmSync(instanceRoot, { recursive: true, force: true });
    }
  });
});
