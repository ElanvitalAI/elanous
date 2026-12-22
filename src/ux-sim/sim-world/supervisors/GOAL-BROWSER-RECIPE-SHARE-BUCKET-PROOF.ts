import { strict as assert } from 'node:assert';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { createMemberStore } from '../../../nexus/members/member-store.js';
import { createMembersApi } from '../../../nexus/members/members-api.js';
import { RECIPE_BUCKET_PATH } from '../../../nexus/members/recipe-buckets.js';
import { routeRequest, type NexusHttpServerOpts } from '../../../nexus/api/http-server.js';
import { createDevProxyRuntimeRef } from '../../../nexus/api/admin-dev-proxy.js';
import type { SimWorldScenario } from '../types.js';
import site from './fake-issuance.yaml';

const cases = ['GOAL-BROWSER-RECIPE-SHARE-BUCKET-PROOF', 'BROWSER-RECIPE-BUCKET-DENIED', 'BROWSER-RECIPE-BUCKET-REVOKED'] as const;
export const simWorldScenarios: readonly SimWorldScenario[] = cases.map((id, scene) => ({
  id, title: ['One recipe in independent person, project and enterprise buckets',
    'Reader and outsider cannot write, re-share or grant permissions', 'Revocation is immediate and sharing never overwrites a destination'][scene]!,
  async run({ universeRoot, recorder }) {
    const root = mkdtempSync(join(universeRoot, 'recipe-buckets-'));
    const store = createMemberStore({ path: join(root, 'members.sqlite') });
    const origin = new URL((site as { steps: { url: string }[] }).steps[0]!.url).origin;
    const members = Array.from({ length: 3 }, (_, n) => store.register({ sub: `synthetic-${n}`,
      email: `synthetic-${n}@example.test`, emailVerified: true, name: `Synthetic ${n}` },
      { consents: { privacy: 'v1', terms: 'v1' } }));
    const api = createMembersApi({ store, google: { redirectUri: origin + '/v1/members/oauth/google/callback' } as never,
      webOrigin: origin, successRedirectUri: origin + '/member', enterpriseDbPath: join(root, 'enterprise.sqlite') });
    const ask = async (who: number, path: string, method = 'GET', body?: unknown, status = 200) => {
      const request = new Request(origin + RECIPE_BUCKET_PATH + path, { method,
        headers: { origin, cookie: `__Host-elanous_member_session=${members[who]?.session.token ?? 'invalid'}` },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
      const response = await routeRequest(request, { membersApi: api } as NexusHttpServerOpts,
        {} as never, null, createDevProxyRuntimeRef());
      assert.equal(response?.status, status, `${who} ${method} ${path}`);
      return response!.json() as Promise<any>;
    };
    try {
      const person = (await ask(0, '', 'POST', { kind: 'person', title: 'Personal recipes' }, 201)).id;
      const project = (await ask(0, '', 'POST', { kind: 'project', title: 'Project recipes' }, 201)).id;
      const enterprise = (await ask(0, '', 'POST', { kind: 'enterprise', title: 'Enterprise recipes' }, 201)).id;
      const recipe = { name: 'portal', description: 'Open portal', requiredStateKeys: [],
        questions: { ready: { type: 'noul' } }, steps: [{ layer: 'dom', target: { 'data-el': 'preview' } }] };
      const source = `/${person}/recipes/portal`, target = `/${project}/recipes/portal`;
      await ask(0, source, 'PUT', recipe);
      await ask(0, source + '/share', 'POST', { bucketId: project }, 201);
      await ask(0, source + '/share', 'POST', { bucketId: enterprise }, 201);
      await ask(0, `/${project}/members/${members[1]!.id}`, 'PUT', { role: 'reader' });
      await ask(0, `/${person}/members/${members[1]!.id}`, 'PUT', { role: 'reader' });
      if (scene === 0) {
        assert.deepEqual(await ask(1, target), recipe);
        assert.deepEqual(await ask(0, `/${enterprise}/recipes/portal`), recipe);
        await ask(1, `/${enterprise}/recipes/portal`, 'GET', undefined, 403);
        const listed = await ask(1, '');
        assert.deepEqual(new Set(listed.map((b: { id: string }) => b.id)), new Set([person, project]));
        await ask(0, source, 'PUT', { ...recipe, description: 'Updated original' });
        assert.deepEqual(await ask(1, target), recipe);
        await ask(0, `/${project}/members/${members[2]!.id}`, 'PUT', { role: 'writer' });
        await ask(2, target, 'PUT', { ...recipe, description: 'Project edit' });
        assert.equal((await ask(0, source)).description, 'Updated original');
        await ask(2, source, 'PUT', recipe, 403);
      } else if (scene === 1) {
        await ask(1, target, 'PUT', recipe, 403);
        await ask(1, `/${project}/members/${members[2]!.id}`, 'PUT', { role: 'writer' }, 403);
        const own = (await ask(1, '', 'POST', { kind: 'person', title: 'Reader bucket' }, 201)).id;
        await ask(1, source + '/share', 'POST', { bucketId: own }, 403);
        await ask(2, target + `?memberId=${members[0]!.id}`, 'GET', undefined, 403);
        await ask(3, target, 'GET', undefined, 401);
        await ask(0, source + '/share', 'POST', { bucketId: own }, 403);
        assert.deepEqual(await ask(0, target), recipe);
      } else {
        await ask(0, `/${project}/members/${members[1]!.id}`, 'PUT', { role: null });
        await ask(1, target, 'GET', undefined, 403);
        assert.deepEqual(await ask(1, source), recipe);
        assert.deepEqual((await ask(1, '')).map((b: { id: string }) => b.id), [person]);
        await ask(0, source, 'PUT', { ...recipe, description: 'New source version' });
        await ask(0, source + '/share', 'POST', { bucketId: project }, 409);
        assert.deepEqual(await ask(0, target), recipe);
      }
      recorder.event('recipe-bucket-proof', { scene: id, permissionsSeparated: true });
      return { ok: true };
    } finally { store.close(); rmSync(root, { recursive: true, force: true }); }
  },
}));
