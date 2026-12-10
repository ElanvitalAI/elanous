import { afterEach, describe, expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createMemberStore } from './member-store.js';

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function tempDbPath(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(dir);
  return join(dir, 'members.sqlite');
}

function registerMember(
  store: ReturnType<typeof createMemberStore>,
  sub: string,
  email: string,
  name: string,
  at = '2026-12-01T00:00:00.000Z',
) {
  return store.register(
    { sub, email, emailVerified: true, name },
    { consents: { privacy: 'v1', terms: 'v1' } },
    at,
    false,
  );
}

describe('ENT-ORG-LEDGER', () => {
  test('preserves and updates a legacy organization across migration and reopen', () => {
    const dbPath = tempDbPath('ent-org-legacy-roundtrip-');
    const legacy = new Database(dbPath, { create: true });
    legacy.exec(`
      CREATE TABLE orgs (
        id TEXT PRIMARY KEY, slug TEXT NOT NULL UNIQUE, display_name TEXT NOT NULL,
        plan TEXT NOT NULL, status TEXT NOT NULL, created_by TEXT NOT NULL, created_at TEXT NOT NULL
      );
      INSERT INTO orgs VALUES ('org-old', 'old-org', 'Old Org', 'enterprise-trial', 'active', 'admin', '2026-12-01T00:00:00.000Z');
    `);
    legacy.close();

    const store = createMemberStore({ path: dbPath });
    try {
      expect(store.getOrg('old-org')?.id).toBe('org-old');
      expect(store.updateOrgPlan('org-old', 'enterprise-paid')?.plan).toBe('enterprise-paid');
      expect(store.createOrg({ slug: 'new-org', displayName: 'New Org', createdBy: 'admin' }).slug).toBe('new-org');
    } finally {
      store.close();
    }
    const reopened = createMemberStore({ path: dbPath });
    try {
      expect(reopened.getOrg('old-org')?.plan).toBe('enterprise-paid');
      expect(reopened.getOrg('new-org')?.displayName).toBe('New Org');
    } finally {
      reopened.close();
    }
  });

  test('migrates all four org tables on both fresh and pre-existing member databases without touching legacy rows', () => {
    const dbPath = tempDbPath('ent-org-migrate-');

    // Seed a legacy pre-org database containing members, referral codes, and event codes.
    const legacy = new Database(dbPath, { create: true });
    legacy.exec(`
      CREATE TABLE members (
        id TEXT PRIMARY KEY, google_sub TEXT NOT NULL UNIQUE, email TEXT NOT NULL COLLATE NOCASE UNIQUE,
        name TEXT NOT NULL, referral_code TEXT NOT NULL UNIQUE, invited_by TEXT REFERENCES members(id),
        event_code TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
      );
      CREATE TABLE member_plan_catalog (plan TEXT PRIMARY KEY, entitlements_json TEXT NOT NULL);
      INSERT INTO member_plan_catalog (plan, entitlements_json) VALUES ('free', '{}');
      INSERT INTO members (id, google_sub, email, name, referral_code, invited_by, event_code, created_at, updated_at)
        VALUES ('m-legacy-1', 'sub-legacy-1', 'legacy@example.com', 'Legacy User', 'LEGREF1234', NULL, NULL, '2026-11-01T00:00:00.000Z', '2026-11-01T00:00:00.000Z');
    `);
    legacy.close();

    // Opening via createMemberStore must idempotently migrate all four org tables.
    const store = createMemberStore({ path: dbPath });
    try {
      store.provisionEventCode({
        code: 'EVENT-KEEP',
        maxUses: 5, // 출처: 내부 문서 `ENTERPRISE-SPACE` §3b (test fixture)
        startsAt: '2026-12-01T00:00:00.000Z',
        endsAt: '2026-12-31T00:00:00.000Z',
      });
      expect(store.memberForGoogleSub('sub-legacy-1')?.id).toBe('m-legacy-1');
      expect(store.validateCode('LEGREF1234', 'referral').valid).toBe(true);
      expect(store.validateCode('EVENT-KEEP', 'event', '2026-12-10T00:00:00.000Z').valid).toBe(true);
    } finally {
      store.close();
    }

    // Reopen raw SQLite to confirm all four tables exist and reopening createMemberStore is idempotent.
    const inspect = new Database(dbPath, { readonly: true });
    try {
      const tables = (inspect.query(`
        SELECT name FROM sqlite_master
        WHERE type = 'table' AND name IN ('orgs', 'org_memberships', 'org_signup_codes', 'org_signup_requests')
        ORDER BY name
      `).all() as Array<{ name: string }>).map((row) => row.name);
      expect(tables).toEqual(['org_memberships', 'org_signup_codes', 'org_signup_requests', 'orgs']);
    } finally {
      inspect.close();
    }

    const reopened = createMemberStore({ path: dbPath });
    try {
      expect(reopened.listOrgs()).toEqual([]);
      expect(reopened.validateCode('LEGREF1234', 'referral').valid).toBe(true);
    } finally {
      reopened.close();
    }
  });

  test('validateCode(..., "org") enforces active window, revocation, org status, maxUses, and strict kind isolation', () => {
    const dbPath = tempDbPath('ent-org-validate-');
    const store = createMemberStore({ path: dbPath });
    try {
      store.provisionPlan({ plan: 'enterprise-trial', entitlements: { 'org.market': true, 'org.bucket': true } });
      store.provisionEventCode({
        code: 'EVENT-2026',
        maxUses: 10, // 출처: 내부 문서 `ENTERPRISE-SPACE` §3b (test fixture)
        startsAt: '2026-12-01T00:00:00.000Z',
        endsAt: '2026-12-31T00:00:00.000Z',
      });
      const m1 = registerMember(store, 'sub-1', 'a@example.com', 'Alice');
      const m2 = registerMember(store, 'sub-2', 'b@example.com', 'Bob');
      const m3 = registerMember(store, 'sub-3', 'c@example.com', 'Carol');

      const org = store.createOrg({
        slug: 'customer-k',
        displayName: 'Customer K',
        plan: 'enterprise-trial',
        trialEndsAt: '2027-06-30T14:59:59.000Z',
        createdBy: 'platform-admin',
      }, '2026-12-01T00:00:00.000Z');

      const codeRec = store.issueOrgSignupCode({
        orgId: org.id,
        code: 'K-TEAM-2027',
        startsAt: '2026-12-10T00:00:00.000Z',
        endsAt: '2027-01-10T00:00:00.000Z',
        maxUses: 2, // 출처: 내부 문서 `ENTERPRISE-SPACE` §3b (test fixture)
      }, '2026-12-01T00:00:00.000Z');
      expect(codeRec.code).toBe('K-TEAM-2027');

      // Before start window -> inactive
      expect(store.validateCode('K-TEAM-2027', 'org', '2026-12-09T23:59:59.999Z')).toEqual({ valid: false, reason: 'inactive' });
      // Inside window (case-insensitive) -> valid with org metadata
      expect(store.validateCode('k-team-2027', 'org', '2026-12-10T00:00:00.000Z')).toEqual({
        valid: true,
        kind: 'org',
        referredReward: null,
        orgId: org.id,
        orgSlug: 'customer-k',
        orgDisplayName: 'Customer K',
      });
      // At or after end window -> inactive
      expect(store.validateCode('K-TEAM-2027', 'org', '2027-01-10T00:00:00.000Z')).toEqual({ valid: false, reason: 'inactive' });

      // Strict kind isolation: org code never validates as event/referral; event/referral never validate as org
      expect(store.validateCode('K-TEAM-2027', 'event', '2026-12-15T00:00:00.000Z')).toEqual({ valid: false, reason: 'invalid' });
      expect(store.validateCode('K-TEAM-2027', 'referral', '2026-12-15T00:00:00.000Z')).toEqual({ valid: false, reason: 'invalid' });
      expect(store.validateCode('EVENT-2026', 'org', '2026-12-15T00:00:00.000Z')).toEqual({ valid: false, reason: 'invalid' });
      expect(store.validateCode(m1.referralCode, 'org', '2026-12-15T00:00:00.000Z')).toEqual({ valid: false, reason: 'invalid' });
      // Event & referral regression check = 0
      expect(store.validateCode('EVENT-2026', 'event', '2026-12-15T00:00:00.000Z')).toMatchObject({ valid: true, kind: 'event' });
      expect(store.validateCode(m1.referralCode, 'referral', '2026-12-15T00:00:00.000Z')).toEqual({
        valid: true,
        kind: 'referral',
        referredReward: 'none',
      });
      // Unspecified kind resolves org code cleanly without displacing referral/event
      expect(store.validateCode('K-TEAM-2027', undefined, '2026-12-15T00:00:00.000Z')).toMatchObject({
        valid: true,
        kind: 'org',
        orgSlug: 'customer-k',
      });

      // Org status non-active -> inactive
      store.updateOrgStatus(org.id, 'suspended');
      expect(store.validateCode('K-TEAM-2027', 'org', '2026-12-15T00:00:00.000Z')).toEqual({ valid: false, reason: 'inactive' });
      store.updateOrgStatus(org.id, 'grace');
      expect(store.validateCode('K-TEAM-2027', 'org', '2026-12-15T00:00:00.000Z')).toEqual({ valid: false, reason: 'inactive' });
      store.updateOrgStatus(org.id, 'active');
      expect(store.validateCode('K-TEAM-2027', 'org', '2026-12-15T00:00:00.000Z').valid).toBe(true);

      // maxUses enforcement (2 members join -> 3rd exhausted even if m1 later leaves)
      store.addOrgMember({ orgId: org.id, memberId: m1.id, viaCode: 'K-TEAM-2027' }, '2026-12-15T00:00:00.000Z');
      expect(store.validateCode('K-TEAM-2027', 'org', '2026-12-15T01:00:00.000Z').valid).toBe(true);
      store.addOrgMember({ orgId: org.id, memberId: m2.id, viaCode: 'K-TEAM-2027' }, '2026-12-15T02:00:00.000Z');
      expect(store.validateCode('K-TEAM-2027', 'org', '2026-12-15T03:00:00.000Z')).toEqual({ valid: false, reason: 'exhausted' });
      expect(() => store.addOrgMember({ orgId: org.id, memberId: m3.id, viaCode: 'K-TEAM-2027' }, '2026-12-15T03:00:00.000Z'))
        .toThrow('org code exhausted');

      // Leaving preserves historical via_code usage so maxUses cannot be bypassed
      expect(store.removeOrgMember(org.id, m1.id, '2026-12-16T00:00:00.000Z')).toBe(true);
      expect(store.validateCode('K-TEAM-2027', 'org', '2026-12-16T01:00:00.000Z')).toEqual({ valid: false, reason: 'exhausted' });

      // Revocation immediately invalidates a fresh code
      const fresh = store.issueOrgSignupCode({ orgId: org.id, startsAt: '2026-12-01T00:00:00.000Z' }, '2026-12-01T00:00:00.000Z');
      expect(store.validateCode(fresh.code, 'org', '2026-12-16T01:00:00.000Z').valid).toBe(true);
      expect(store.revokeOrgSignupCode(fresh.code, '2026-12-16T02:00:00.000Z')).toBe(true);
      expect(store.validateCode(fresh.code, 'org', '2026-12-16T03:00:00.000Z')).toEqual({ valid: false, reason: 'inactive' });
    } finally {
      store.close();
    }
  });

  test('persists multi-org memberships, roles, plan updates, and org signup requests across cold restart', () => {
    const dbPath = tempDbPath('ent-org-crud-');
    let orgAId = '';
    let orgBId = '';
    let memberId = '';
    let reqId = '';

    const store = createMemberStore({ path: dbPath });
    try {
      store.provisionPlan({ plan: 'enterprise-trial', entitlements: {} });
      store.provisionPlan({ plan: 'enterprise-paid', entitlements: { 'org.paid': true } });
      const m = registerMember(store, 'sub-multi', 'multi@example.com', 'Multi');
      memberId = m.id;

      const orgA = store.createOrg({ slug: 'org-alpha', displayName: 'Alpha Inc', plan: 'enterprise-trial', createdBy: 'admin' }, '2026-12-01T00:00:00.000Z');
      const orgB = store.createOrg({ slug: 'org-beta', displayName: 'Beta LLC', plan: 'enterprise-trial', createdBy: 'admin' }, '2026-12-01T01:00:00.000Z');
      orgAId = orgA.id;
      orgBId = orgB.id;

      store.addOrgMember({ orgId: orgA.id, memberId: m.id, role: 'member' }, '2026-12-02T00:00:00.000Z');
      store.addOrgMember({ orgId: orgB.id, memberId: m.id, role: 'org-admin' }, '2026-12-02T01:00:00.000Z');
      expect(store.setOrgMemberRole(orgA.id, m.id, 'org-admin')).toBe(true);
      expect(store.updateOrgPlan('org-alpha', 'enterprise-paid', null)?.plan).toBe('enterprise-paid');

      const req = store.createOrgSignupRequest({
        memberId: m.id,
        companyName: 'Gamma Studio',
        contactNote: 'team of 15',
      }, '2026-12-03T00:00:00.000Z');
      reqId = req.id;
      expect(req.status).toBe('pending');
      expect(store.updateOrgSignupRequestStatus(req.id, 'created', '2026-12-04T00:00:00.000Z')?.status).toBe('created');
    } finally {
      store.close();
    }

    // Cold reopen confirms full durability
    const reopened = createMemberStore({ path: dbPath });
    try {
      expect(reopened.getOrg('org-alpha')?.plan).toBe('enterprise-paid');
      expect(reopened.orgsForMember(memberId).map((o) => `${o.slug}:${o.role}`)).toEqual([
        'org-alpha:org-admin',
        'org-beta:org-admin',
      ]);
      expect(reopened.removeOrgMember(orgBId, memberId, '2026-12-05T00:00:00.000Z')).toBe(true);
      expect(reopened.orgsForMember(memberId).map((o) => o.id)).toEqual([orgAId]);
      expect(reopened.listOrgMembers(orgBId).length).toBe(0);
      expect(reopened.listOrgMembers(orgBId, { includeLeft: true }).length).toBe(1);
      expect(reopened.listOrgSignupRequests('created').map((r) => r.id)).toEqual([reqId]);
    } finally {
      reopened.close();
    }
  });
});
