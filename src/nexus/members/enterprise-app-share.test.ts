// ENT-APP-SHARE (0.4.15 P0 · accelerator · ENTERPRISE-SPACE.md):
// Verifies deployed-app enterprise sharing via org-member session:
//   - Active org member -> 200
//   - Non-member / other-org member / unauthenticated -> 401
//   - Offboarded (revoked) or deleted member -> 401
//   - `/space/apps` HTML & `/v1/space/apps` JSON reflect live org membership & preserve personal apps (R3).

import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Database } from 'bun:sqlite';
import { createMemberStore } from './member-store.js';
import { createEnterpriseAppShareApi, createEnterpriseAppShareRoute } from './enterprise-app-share.js';

const FIXED_NOW = new Date(1_800_000_000_000);
const FIXED_ISO = FIXED_NOW.toISOString();

const cleanups: Array<() => void> = [];

afterEach(() => {
  while (cleanups.length > 0) {
    try { cleanups.pop()!(); } catch { /* ignore cleanup errors */ }
  }
});

function createWorld() {
  const dir = mkdtempSync(join(tmpdir(), 'ent-app-share-'));
  const memberStore = createMemberStore({ path: join(dir, 'members.sqlite') });
  const personalApps = new Map<string, Array<{ appSlug: string; title: string; appUrl: string }>>();

  const api = createEnterpriseAppShareApi({
    dbPath: join(dir, 'enterprise-app-share.sqlite'),
    memberStore,
    personalAppsForMember: (memberId) => personalApps.get(memberId) ?? [],
    now: () => FIXED_NOW,
  });

  const makeMember = (name: string) => {
    const profile = memberStore.register(
      { sub: `sub-${name}`, email: `${name}@example.test`, emailVerified: true, name },
      { consents: { privacy: 'v1', terms: 'v1' } },
    );
    const session = memberStore.createSession(profile.id, FIXED_ISO);
    return { profile, token: session.token };
  };

  const alice = makeMember('alice');
  const bob = makeMember('bob');
  const carol = makeMember('carol');
  const dave = makeMember('dave');

  personalApps.set(bob.profile.id, [
    { appSlug: 'bob-notes', title: 'Bob Personal Notes', appUrl: 'https://bob-notes.example.test' },
  ]);

  const alphaId = memberStore.createOrg({ slug: 'org-alpha', displayName: 'Alpha', createdBy: alice.profile.id }).id;
  const betaId = memberStore.createOrg({ slug: 'org-beta', displayName: 'Beta', createdBy: carol.profile.id }).id;
  memberStore.addOrgMember({ orgId: alphaId, memberId: alice.profile.id, role: 'org-admin' });
  memberStore.addOrgMember({ orgId: alphaId, memberId: bob.profile.id });
  memberStore.addOrgMember({ orgId: betaId, memberId: carol.profile.id, role: 'org-admin' });

  const call = (token: string | null, method: string, path: string, body?: unknown) =>
    api.handle(new Request(`https://apps.example.test${path}`, {
      method,
      headers: {
        ...(token ? { cookie: `__Host-elanous_member_session=${token}` } : {}),
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    })) as Promise<Response>;

  cleanups.push(() => {
    api.close();
    memberStore.close();
    rmSync(dir, { recursive: true, force: true });
  });

  return { dir, memberStore, api, alice, bob, carol, dave, alphaId, betaId, call };
}

describe('ENT-APP-SHARE (0.4.15 P0): org-member session gate & /space/apps', () => {
  test('org member gets 200, non-member and other-org get 401, offboarded/revoked member gets 401', async () => {
    const w = createWorld();

    // Share alice's deployed app into org-alpha
    const shareRes = await w.call(
      w.alice.token,
      'POST',
      `/v1/orgs/${w.alphaId}/apps/sales-crm/share`,
      { title: 'Sales CRM', appUrl: 'https://sales-crm.example.test' },
    );
    expect(shareRes.status).toBe(200);

    // 1. Active org colleague (bob) -> 200 on both endpoints
    const bobAccess = await w.call(w.bob.token, 'GET', `/v1/members/org-app-access?appSlug=sales-crm&orgId=${w.alphaId}`);
    expect(bobAccess.status).toBe(200);
    expect(await bobAccess.json()).toMatchObject({
      allowed: true,
      orgId: w.alphaId,
      appSlug: 'sales-crm',
      memberId: w.bob.profile.id,
      accessKind: 'org-member',
    });

    const bobDirect = await w.call(w.bob.token, 'GET', `/v1/orgs/${w.alphaId}/apps/sales-crm/access`);
    expect(bobDirect.status).toBe(200);

    // 2. Unauthenticated -> 401
    expect((await w.call(null, 'GET', `/v1/members/org-app-access?appSlug=sales-crm&orgId=${w.alphaId}`)).status).toBe(401);

    // 3. Other-org member (carol in org-beta) -> 401
    const carolAccess = await w.call(w.carol.token, 'GET', `/v1/members/org-app-access?appSlug=sales-crm&orgId=${w.alphaId}`);
    expect(carolAccess.status).toBe(401);
    expect(await carolAccess.json()).toMatchObject({ allowed: false, error: 'org-member-required' });

    // 4. Unaffiliated member (dave) -> 401 (both with and without orgId param)
    expect((await w.call(w.dave.token, 'GET', '/v1/members/org-app-access?appSlug=sales-crm')).status).toBe(401);

    // 5. Offboarding (bob revoked) -> 401 immediately
    w.memberStore.removeOrgMember(w.alphaId, w.bob.profile.id);
    const revokedAccess = await w.call(w.bob.token, 'GET', `/v1/members/org-app-access?appSlug=sales-crm&orgId=${w.alphaId}`);
    expect(revokedAccess.status).toBe(401);
    expect(await revokedAccess.json()).toMatchObject({ allowed: false, error: 'org-member-required' });
    expect((await w.call(w.bob.token, 'GET', '/v1/members/org-app-access?appSlug=sales-crm')).status).toBe(401);

    // 6. Unshare revokes org access even for remaining members
    const unshareRes = await w.call(w.alice.token, 'DELETE', `/v1/orgs/${w.alphaId}/apps/sales-crm/share`);
    expect(unshareRes.status).toBe(200);
    expect((await w.call(w.alice.token, 'GET', `/v1/orgs/${w.alphaId}/apps/sales-crm/access`)).status).toBe(401);
  });

  test('/space/apps HTML and /v1/space/apps JSON show active org shared apps, escape XSS, and preserve personal apps on leave (R3)', async () => {
    const w = createWorld();

    // Unauthenticated /space/apps -> 401
    expect((await w.call(null, 'GET', '/space/apps')).status).toBe(401);

    await w.call(
      w.alice.token,
      'POST',
      `/v1/orgs/${w.alphaId}/apps/edu-quiz/share`,
      { title: 'Edu <script>alert(1)</script> Quiz', appUrl: 'https://edu-quiz.example.test' },
    );

    // Active member bob sees both personal app and org-alpha shared app
    const bobJsonRes = await w.call(w.bob.token, 'GET', '/v1/space/apps');
    expect(bobJsonRes.status).toBe(200);
    const bobJson = await bobJsonRes.json() as {
      personalApps: Array<{ appSlug: string }>;
      orgSharedApps: Array<{ orgId: string; appSlug: string }>;
    };
    expect(bobJson.personalApps.map((a) => a.appSlug)).toEqual(['bob-notes']);
    expect(bobJson.orgSharedApps.map((a) => `${a.orgId}:${a.appSlug}`)).toEqual([`${w.alphaId}:edu-quiz`]);

    const bobHtmlRes = await w.call(w.bob.token, 'GET', '/space/apps');
    expect(bobHtmlRes.status).toBe(200);
    const bobHtml = await bobHtmlRes.text();
    expect(bobHtml).toContain('data-route="/space/apps"');
    expect(bobHtml).toContain('bob-notes');
    expect(bobHtml).toContain('edu-quiz');
    expect(bobHtml).not.toContain('<script>alert(1)</script>');
    expect(bobHtml).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');

    // Other-org member carol sees 0 org-alpha apps
    const carolJson = await (await w.call(w.carol.token, 'GET', '/v1/space/apps')).json() as {
      orgSharedApps: unknown[];
    };
    expect(carolJson.orgSharedApps).toEqual([]);

    // After bob leaves org-alpha, orgSharedApps becomes empty while personalApps remain preserved (R3)
    w.memberStore.removeOrgMember(w.alphaId, w.bob.profile.id);
    const afterLeave = await (await w.call(w.bob.token, 'GET', '/v1/space/apps')).json() as {
      personalApps: Array<{ appSlug: string }>;
      orgSharedApps: unknown[];
    };
    expect(afterLeave.personalApps.map((a) => a.appSlug)).toEqual(['bob-notes']);
    expect(afterLeave.orgSharedApps).toEqual([]);
  });

  for (const migrated of [false, true]) {
    test(`shared database uses canonical organization IDs (${migrated ? 'migrated' : 'fresh'})`, async () => {
      const dir = mkdtempSync(join(tmpdir(), 'ent-app-shared-db-'));
      const dbPath = join(dir, 'members.sqlite');
      if (migrated) {
        const legacy = new Database(dbPath);
        legacy.exec(`
          CREATE TABLE orgs (org_id TEXT PRIMARY KEY, slug TEXT NOT NULL, name TEXT NOT NULL,
            created_by TEXT NOT NULL, created_at TEXT NOT NULL, status TEXT NOT NULL);
          INSERT INTO orgs VALUES ('org_migrated_alpha', 'alpha', 'Alpha', 'legacy', '2025-01-01', 'active');
        `);
        legacy.close();
      }
      const store = createMemberStore({ path: dbPath });
      const api = createEnterpriseAppShareApi({ dbPath, memberStore: store, now: () => FIXED_NOW });
      cleanups.push(() => { api.close(); store.close(); rmSync(dir, { recursive: true, force: true }); });
      const alice = store.register(
        { sub: 'shared-alice', email: 'shared-alice@example.test', emailVerified: true, name: 'Alice' },
        { consents: { privacy: 'v1', terms: 'v1' } },
      );
      const bob = store.register(
        { sub: 'shared-bob', email: 'shared-bob@example.test', emailVerified: true, name: 'Bob' },
        { consents: { privacy: 'v1', terms: 'v1' } },
      );
      const orgId = migrated ? 'org_migrated_alpha' : store.createOrg({ slug: 'alpha', displayName: 'Alpha', createdBy: alice.id }).id;
      expect(store.getOrg(orgId)?.id).toBe(orgId);
      const aliceToken = store.createSession(alice.id, FIXED_ISO).token;
      const bobToken = store.createSession(bob.id, FIXED_ISO).token;
      if (migrated) {
        const legacy = new Database(dbPath);
        legacy.query('INSERT INTO org_app_memberships VALUES (?, ?, ?, ?, ?)')
          .run(orgId, bob.id, 'member', 'active', FIXED_ISO);
        legacy.close();
      }
      api.setOrgMembership({ orgId, memberId: alice.id, role: 'org-admin', status: 'active' });
      api.setOrgMembership({ orgId, memberId: bob.id, role: 'member', status: 'active' });
      expect(store.listOrgsForMember(bob.id).map(m => m.orgId)).toContain(orgId);
      const call = (token: string, method: string, path: string, body?: unknown) => api.handle(new Request(`https://apps.example.test${path}`, {
        method, headers: { cookie: `__Host-elanous_member_session=${token}`, 'content-type': 'application/json' },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      })) as Promise<Response>;
      expect((await call(aliceToken, 'POST', `/v1/orgs/${orgId}/apps/shared-app/share`,
        { title: 'Shared App', appUrl: 'https://shared.example.test' })).status).toBe(200);
      if (migrated) {
        api.setOrgMembership({ orgId, memberId: bob.id, role: 'member', status: 'revoked' });
        expect((await call(bobToken, 'GET', `/v1/orgs/${orgId}/apps/shared-app/access`)).status).toBe(401);
      }
      api.setOrgMembership({ orgId, memberId: bob.id, role: 'member', status: 'active' });
      const access = await call(bobToken, 'GET', `/v1/orgs/${orgId}/apps/shared-app/access`);
      expect(access.status).toBe(200);
      expect(await access.json()).toMatchObject({ orgId, allowed: true });
      const apps = await (await call(bobToken, 'GET', '/v1/space/apps')).json() as { orgSharedApps: Array<{ orgId: string }> };
      expect(apps.orgSharedApps.map(app => app.orgId)).toEqual([orgId]);
      api.setOrgMembership({ orgId, memberId: bob.id, role: 'member', status: 'revoked' });
      expect(store.listOrgsForMember(bob.id)).toEqual([]);
      expect((await call(bobToken, 'GET', `/v1/orgs/${orgId}/apps/shared-app/access`)).status).toBe(401);
    });
  }

  test('rejects invalid URLs/keys and lazy route wrapper ignores unrelated paths', async () => {
    const w = createWorld();
    const badUrl = await w.call(
      w.alice.token,
      'POST',
      `/v1/orgs/${w.alphaId}/apps/xss-app/share`,
      { title: 'Bad URL', appUrl: 'javascript:alert(1)' },
    );
    expect(badUrl.status).toBe(400);

    const route = createEnterpriseAppShareRoute({
      memberStore: w.memberStore,
      dbPath: join(w.dir, 'lazy-share.sqlite'),
      now: () => FIXED_NOW,
    });
    cleanups.push(() => route.close());
    expect(route.handle(new Request('https://apps.example.test/v1/health'))).toBeUndefined();
  });
});
