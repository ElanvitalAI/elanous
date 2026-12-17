import { Database } from 'bun:sqlite';
import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createMemberStore } from './member-store.js';
import { createMembersApi } from './members-api.js';
import { createOrgAdminStore } from './org-admin-store.js';
import { migrateOrgLedger } from './org-ledger.js';
import { createOrgMarketStore } from './org-market-store.js';
import { createEnterpriseBucketApi } from './enterprise-bucket.js';
import {
  ensureEnterpriseProvisionSchema, provisionEnterpriseWorkshopSpace, renderEnterpriseSpaceRecord, type EnterpriseWorkshopProvisionInput,
} from './enterprise-k-provision.js';

type LedgerModule = 'member' | 'admin' | 'market' | 'bucket' | 'provision';

interface LedgerCase {
  readonly initialOrder: readonly LedgerModule[];
  readonly restartOrder: readonly LedgerModule[];
  readonly legacy: 'workshop' | 'market-bucket' | null;
}

test('admin can write to a member-created database and the member ledger reads the same org', () => {
  const root = mkdtempSync(join(tmpdir(), 'enterprise-ledger-'));
  const path = join(root, 'members.sqlite');
  const member = createMemberStore({ path });
  const admin = createOrgAdminStore({ path });
  try {
    const org = admin.createOrg({
      slug: 'workshop', displayName: 'Workshop', plan: 'enterprise-trial', actorEmailSha256: 'a'.repeat(64),
    });
    expect(member.getOrg('workshop')).toMatchObject({ id: org.id, displayName: 'Workshop' });
  } finally {
    admin.close();
    member.close();
    rmSync(root, { recursive: true, force: true });
  }
});

const at = '2026-12-01T00:00:00.000Z';
const now = () => Date.parse(at);
const modules: readonly LedgerModule[] = ['member', 'admin', 'market', 'bucket', 'provision'];

function openModules(path: string, order: readonly LedgerModule[]) {
  const open = {
    member: () => createMemberStore({ path, now }),
    admin: () => createOrgAdminStore({ path, now }),
    market: () => createOrgMarketStore({ dbPath: path, now: () => new Date(at) }),
    bucket: () => createEnterpriseBucketApi({
      dbPath: path,
      now: () => new Date(at),
      memberStore: { memberForSession: (token, time) => stores.member.memberForSession(token, time) },
    }),
    provision: () => {
      const db = new Database(path, { create: true });
      ensureEnterpriseProvisionSchema(db);
      return db;
    },
  };
  const stores = {} as { [K in LedgerModule]: ReturnType<(typeof open)[K]> };
  const opened: Array<{ close(): void }> = [];
  function initialize<K extends LedgerModule>(module: K) {
    const store = open[module]() as (typeof stores)[K];
    opened.push(store);
    stores[module] = store;
  }
  const close = () => opened.splice(0).reverse().forEach(store => store.close());
  try {
    order.forEach(initialize);
    return { ...stores, close };
  } catch (error) {
    close();
    throw error;
  }
}

function seedWorkshopDatabase(path: string) {
  using db = new Database(path, { create: true });
  // The original provisioner used these incompatible column names.
  db.exec(`
    CREATE TABLE orgs (org_id TEXT PRIMARY KEY, slug TEXT UNIQUE NOT NULL, name TEXT NOT NULL,
      plan TEXT NOT NULL, trial_ends_at TEXT NOT NULL, quota_bytes INTEGER NOT NULL, created_at TEXT NOT NULL);
    CREATE TABLE org_signup_codes (code TEXT PRIMARY KEY, org_id TEXT NOT NULL, max_uses INTEGER NOT NULL,
      uses INTEGER NOT NULL DEFAULT 0, revoked INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL);
    CREATE TABLE org_market_items (org_id TEXT NOT NULL, item_id TEXT NOT NULL, title TEXT NOT NULL,
      version TEXT NOT NULL, license TEXT NOT NULL, visibility TEXT NOT NULL, status TEXT NOT NULL,
      summary TEXT NOT NULL, listed_at TEXT NOT NULL, PRIMARY KEY (org_id, item_id));
  `);
  db.query('INSERT INTO orgs VALUES (?, ?, ?, ?, ?, ?, ?)').run(
    'org-legacy', 'legacy', 'Legacy Workshop', 'enterprise-trial', at, 32, at,
  );
  db.query('INSERT INTO org_signup_codes VALUES (?, ?, ?, ?, ?, ?)').run('LEGACY-CODE', 'org-legacy', 2, 1, 0, at);
  db.query('INSERT INTO org_market_items VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)').run(
    'org-legacy', 'legacy-plugin', 'Legacy Plugin', '1.0.0', 'MIT', 'internal', 'listed', 'Example', at,
  );
}

function seedMarketAndBucketDatabase(path: string) {
  using db = new Database(path, { create: true });
  db.exec(`
    CREATE TABLE orgs (id TEXT PRIMARY KEY, slug TEXT NOT NULL UNIQUE, name TEXT NOT NULL,
      status TEXT NOT NULL, plan_id TEXT NOT NULL, trial_ends_at TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
    CREATE TABLE org_memberships (org_id TEXT NOT NULL, member_id TEXT NOT NULL, role TEXT NOT NULL,
      status TEXT NOT NULL, updated_at TEXT NOT NULL, PRIMARY KEY (org_id, member_id));
  `);
  db.query('INSERT INTO orgs VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(
    'org-legacy', 'legacy', 'Legacy Market', 'active', 'enterprise-trial', null, at, at,
  );
  db.query('INSERT INTO org_memberships VALUES (?, ?, ?, ?, ?)').run('org-legacy', 'legacy-active', 'member', 'active', at);
  db.query('INSERT INTO org_memberships VALUES (?, ?, ?, ?, ?)').run('org-legacy', 'legacy-revoked', 'member', 'revoked', at);
}

const legacyVariants: readonly LedgerCase['legacy'][] = [null, 'workshop', 'market-bucket'];
const cases: LedgerCase[] = legacyVariants.flatMap(legacy => modules.map((_, i) => {
  const restart = (i + 2) % modules.length;
  return {
    initialOrder: [...modules.slice(i), ...modules.slice(0, i)],
    restartOrder: [...modules.slice(restart), ...modules.slice(0, restart)].reverse(),
    legacy,
  };
}));

for (const { initialOrder, restartOrder, legacy } of cases) {
  test(`${legacy ? `migrated ${legacy}` : 'fresh'} database with ${initialOrder.join(', ')} then restart with ${restartOrder.join(', ')}`, async () => {
    const root = mkdtempSync(join(tmpdir(), 'enterprise-ledger-'));
    const path = join(root, 'members.sqlite');
    let stores: ReturnType<typeof openModules> | undefined;
    try {
      if (legacy === 'workshop') seedWorkshopDatabase(path);
      if (legacy === 'market-bucket') seedMarketAndBucketDatabase(path);
      stores = openModules(path, initialOrder);
      if (legacy === 'workshop') {
        expect(stores.market.findOrg('legacy')).toMatchObject({ id: 'org-legacy', name: 'Legacy Workshop' });
        expect(stores.admin.listSignupCodes('legacy')).toMatchObject([{ code: 'LEGACY-CODE', usesCount: 1 }]);
        expect(stores.bucket.storageForOrg('org-legacy')).toEqual({ usedBytes: 0, limitBytes: 32 });
        expect(stores.provision.query('SELECT item_id FROM org_workshop_seed_plugins').get()).toEqual({ item_id: 'legacy-plugin' });
      }

      if (legacy === 'market-bucket') {
        expect(stores.admin.getOrg('legacy')?.displayName).toBe('Legacy Market');
        expect(stores.market.activeOrgsForMember('legacy-active').map(org => org.id)).toEqual(['org-legacy']);
        expect(stores.market.activeOrgsForMember('legacy-revoked')).toEqual([]);
      }

      const org = stores.admin.createOrg({
        slug: 'workshop', displayName: 'Workshop', plan: 'enterprise-trial', actorEmailSha256: 'a'.repeat(64),
      });
      const input: EnterpriseWorkshopProvisionInput = {
        orgId: org.id, orgSlug: org.slug, orgDisplayName: org.displayName, planKey: org.plan,
        trialEndsAtIso: '2027-01-01T00:00:00.000Z', quotaBytes: 32, signupCode: 'WORKSHOP-CODE',
        signupMaxUses: 2, workspaceUrl: 'https://example.test', nowIso: at,
        seedPlugins: ['sample-one', 'sample-two'].map(id => ({
          id, title: id, version: '1.0.0', license: 'MIT', securityScan: 'safe', summary: 'Example',
        })),
      };
      writeFileSync(join(root, 'ENTERPRISE-SPACE.md'), renderEnterpriseSpaceRecord(input));
      expect(provisionEnterpriseWorkshopSpace(stores.provision, input, join(root, 'ENTERPRISE-SPACE.md'))).toMatchObject({
        orgCreated: false, signupCodeCreated: true, totalListedPlugins: 2,
      });
      const { id: memberId } = stores.member.register(
        { sub: 'synthetic-member', email: 'member@example.test', name: 'Member', emailVerified: true },
        { consents: { privacy: 'v1', terms: 'v1' } },
      );
      if (legacy === 'workshop') {
        expect(stores.member.redeemOrgSignupCode(memberId, 'LEGACY-CODE').outcome).toBe('joined');
        expect(stores.member.validateCode('LEGACY-CODE', 'org')).toMatchObject({ valid: false, reason: 'exhausted' });
      }
      expect(stores.member.redeemOrgSignupCode(memberId, input.signupCode).outcome).toBe('joined');
      expect(stores.market.activeOrgsForMember(memberId)).toContainEqual({
        id: org.id, slug: org.slug, name: org.displayName, status: 'active',
        plan: org.plan, trialEndsAt: org.trialEndsAt,
      });
      stores.market.publishItem({
        orgId: org.id, kind: 'plugin', name: 'market-plugin', version: '1.0.0',
        artifact: { sha256: 'b'.repeat(64), bytes: 5, key: 'plugin.zip' },
      });
      const { token } = stores.member.createSession(memberId, at);
      const request = (method = 'GET', body?: string) => new Request(
        `http://example.test/v1/orgs/${org.id}/bucket/files/note.txt`,
        { method, body, headers: { authorization: `Bearer ${token}` } },
      );
      expect((await stores.bucket.handle(request('PUT', 'hello')))?.status).toBe(201);
      stores.close();

      stores = openModules(path, restartOrder);
      expect(stores.admin.getOrg(org.id)?.displayName).toBe('Workshop');
      expect(stores.admin.listSignupCodes(org.id)).toMatchObject([{ code: input.signupCode, usesCount: 1 }]);
      expect(stores.member.listOrgsForMember(memberId).map(row => row.orgId)).toContain(org.id);
      expect(stores.market.buildSignedIndex(org.id).index.plugins).toMatchObject([{ name: 'market-plugin' }]);
      expect(stores.bucket.storageForOrg(org.id)).toEqual({ usedBytes: 5, limitBytes: input.quotaBytes });
      expect(await (await stores.bucket.handle(request()))?.text()).toBe('hello');
      expect(provisionEnterpriseWorkshopSpace(stores.provision, input, join(root, 'ENTERPRISE-SPACE.md'))).toMatchObject({
        orgCreated: false, signupCodeCreated: false, seededPluginIds: [], totalListedPlugins: 2,
      });
      stores.market.removeMembership(org.id, memberId);
      expect(stores.member.listOrgsForMember(memberId).map(row => row.orgId)).not.toContain(org.id);
      expect((await stores.bucket.handle(request()))?.status).toBe(403);
    } finally {
      stores?.close();
      rmSync(root, { recursive: true, force: true });
    }
  });
}

test('legacy market memberships with owner/admin roles and repeated joins migrate into the ledger', () => {
  const root = mkdtempSync(join(tmpdir(), 'enterprise-ledger-roles-'));
  const path = join(root, 'members.sqlite');
  try {
    {
      using db = new Database(path, { create: true });
      db.exec(`
        CREATE TABLE orgs (id TEXT PRIMARY KEY, slug TEXT NOT NULL UNIQUE, name TEXT NOT NULL, status TEXT NOT NULL,
          plan_id TEXT NOT NULL, trial_ends_at TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
        CREATE TABLE org_memberships (id TEXT PRIMARY KEY, org_id TEXT NOT NULL, member_id TEXT NOT NULL,
          role TEXT NOT NULL DEFAULT 'member', joined_at TEXT NOT NULL, left_at TEXT);
      `);
      db.query('INSERT INTO orgs VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run('org-m', 'm', 'Market', 'active', 'enterprise-trial', null, at, at);
      const add = db.query('INSERT INTO org_memberships VALUES (?, ?, ?, ?, ?, ?)');
      add.run('m1', 'org-m', 'owner-1', 'owner', at, null);
      add.run('m2', 'org-m', 'admin-1', 'admin', at, null);
      add.run('m3', 'org-m', 'member-1', 'member', '2026-11-01T00:00:00.000Z', '2026-11-02T00:00:00.000Z');
      add.run('m4', 'org-m', 'member-1', 'member', at, null);
    }
    using db = new Database(path);
    migrateOrgLedger(db);
    migrateOrgLedger(db);
    expect(db.query('SELECT member_id, role, left_at FROM org_memberships ORDER BY member_id').all()).toEqual([
      { member_id: 'admin-1', role: 'org-admin', left_at: null },
      { member_id: 'member-1', role: 'member', left_at: null },
      { member_id: 'owner-1', role: 'org-admin', left_at: null },
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('members HTTP bucket route resolves the ledger slug and enforces trial expiry', async () => {
  const root = mkdtempSync(join(tmpdir(), 'enterprise-ledger-http-'));
  const path = join(root, 'members.sqlite');
  let clock = now();
  const store = createMemberStore({ path, now: () => clock });
  const admin = createOrgAdminStore({ path, now: () => clock });
  try {
    const org = admin.createOrg({
      slug: 'workshop-http', displayName: 'Workshop HTTP', plan: 'enterprise-trial',
      trialEndsAt: '2027-01-01T00:00:00.000Z', actorEmailSha256: 'a'.repeat(64),
    });
    const member = store.register(
      { sub: 'workshop-member', email: 'member@example.test', name: 'Member', emailVerified: true },
      { consents: { privacy: 'v1', terms: 'v1' } },
    );
    {
      using db = new Database(path);
      const input: EnterpriseWorkshopProvisionInput = {
        orgId: org.id, orgSlug: org.slug, orgDisplayName: org.displayName, planKey: org.plan,
        trialEndsAtIso: '2027-01-01T00:00:00.000Z', quotaBytes: 32, signupCode: 'HTTP-CODE',
        signupMaxUses: 1, workspaceUrl: 'https://example.test', nowIso: at,
        seedPlugins: ['sample-one', 'sample-two'].map(id => ({
          id, title: id, version: '1.0.0', license: 'MIT', securityScan: 'safe', summary: 'Example',
        })),
      };
      writeFileSync(join(root, 'ENTERPRISE-SPACE.md'), renderEnterpriseSpaceRecord(input));
      provisionEnterpriseWorkshopSpace(db, input, join(root, 'ENTERPRISE-SPACE.md'));
    }
    expect(store.redeemOrgSignupCode(member.id, 'HTTP-CODE').outcome).toBe('joined');
    const api = createMembersApi({
      store, enterpriseDbPath: path, now: () => clock,
      google: { redirectUri: 'https://api.example.test/v1/members/oauth/google/callback' } as never,
      successRedirectUri: 'https://app.example.test/member', webOrigin: 'https://app.example.test',
    });
    const call = (orgKey: string, method: 'GET' | 'PUT') => {
      const { token } = store.createSession(member.id, new Date(clock).toISOString());
      return api.handle(new Request(`https://api.example.test/v1/orgs/${orgKey}/bucket/files/note.txt`, {
        method,
        headers: { cookie: `__Host-elanous_member_session=${token}`, origin: 'https://app.example.test' },
        body: method === 'PUT' ? 'hello' : undefined,
      }));
    };
    expect((await call('workshop-http', 'PUT'))?.status).toBe(201);
    clock = Date.parse('2027-01-02T00:00:00.000Z');
    expect(await (await call(org.id, 'GET'))?.text()).toBe('hello');
    const denied = await call('workshop-http', 'PUT');
    expect(denied?.status).toBe(403);
    expect(await denied?.json()).toMatchObject({ error: 'org-grace-read-only' });
  } finally {
    admin.close();
    store.close();
    rmSync(root, { recursive: true, force: true });
  }
});
