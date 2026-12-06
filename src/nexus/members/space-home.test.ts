import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createDevProxyRuntimeRef } from "../api/admin-dev-proxy.js";
import { routeRequest, type NexusHttpServerOpts } from "../api/http-server.js";
import { createEnterpriseBucketApi } from "./enterprise-bucket.js";

import { expect, test } from 'bun:test';
import { createFakeMemberOidcWorld } from '../../ux-sim/fake-member-oidc-world.js';
import { SPACE_HOME_PATH, type SpaceHomeSnapshot } from './space-home-contract.js';

test('space home requires a member session', async () => {
  const world = createFakeMemberOidcWorld();
  try {
    const response = await world.membersApi.handle(new Request(
      new URL(SPACE_HOME_PATH, 'https://members.example.test'),
    ));
    expect(response?.status).toBe(401);
  } finally {
    world.close();
  }
});

test('Nexus routes member home, signed market, and bucket against the same membership', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'members-server-wire-'));
  const dbPath = join(dir, 'members.sqlite');
  const world = createFakeMemberOidcWorld({ memberDbPath: dbPath });
  const proxy = createDevProxyRuntimeRef();
  const route = (path: string, init?: RequestInit) => routeRequest(
    new Request(new URL(path, 'https://members.example.test'), init),
    { membersApi: world.membersApi } as NexusHttpServerOpts, {} as never, null, proxy,
  );
  try {
    const org = world.memberStore.createOrg({
      slug: 'customer-k', displayName: 'Customer K', createdBy: 'test',
      plan: 'enterprise-trial', trialEndsAt: '2020-01-01T00:00:00Z',
    });
    world.memberStore.createOrg({ slug: 'other-org', displayName: 'Other Org', createdBy: 'test' });
    const start = await route('/v1/members', {
      method: 'POST',
      headers: { origin: 'https://app.example.test', 'content-type': 'application/json' },
      body: JSON.stringify({ consents: { privacy: 'privacy-v1', terms: 'terms-v1' } }),
    });
    expect(start?.status).toBe(201);
    const auth = world.googleWorld.authorize((await start!.json()).authorizationUrl);
    const callback = await route(`/v1/members/oauth/google/callback?code=${auth.code}&state=${auth.state}`, {
      headers: { cookie: start!.headers.get('set-cookie')!.split(';', 1)[0]! },
    });
    expect(callback?.status).toBe(303);
    const headers = { cookie: callback!.headers.get('set-cookie')!.split(';', 1)[0]! };
    const me = await route('/v1/members', { headers });
    const { member } = await me!.json() as { member: { id: string } };
    world.memberStore.addOrgMember({ orgId: org.id, memberId: member.id });
    const bucket = createEnterpriseBucketApi({ dbPath, memberStore: world.memberStore });
    try {
      bucket.setOrgQuota(org.id, { maxBytes: 100, maxFiles: 10, maxFileBytes: 100 });
    } finally {
      bucket.close();
    }

    const home = await route(SPACE_HOME_PATH, { headers });
    expect(home?.status).toBe(200);
    const snapshot = await home!.json() as SpaceHomeSnapshot;
    expect(snapshot.spaces.map(space => space.slug)).toEqual(['personal', 'customer-k']);
    expect(snapshot.spaces[1]).toMatchObject({ status: 'grace', storage: { usedBytes: 0, limitBytes: 100 } });

    for (const resource of ['market/index.json', 'bucket/files']) {
      const path = `/v1/orgs/customer-k/${resource}`;
      expect((await route(path))?.status).toBe(401);
      expect((await route(path, { headers }))?.status).toBe(200);
      expect((await route(`/v1/orgs/other-org/${resource}`, { headers }))?.status).toBe(403);
    }
    expect((await route('/v1/orgs/customer-k/bucket/files/note.txt', {
      method: 'PUT', headers: { ...headers, origin: 'https://app.example.test' }, body: 'note',
    }))?.status).toBe(403);
  } finally {
    world.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
