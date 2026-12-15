import { expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createOrgAdminStore } from './org-admin-store.js';
import { createOrgLedger, migrateOrgLedger } from './org-ledger.js';
import { createOrgMarketStore } from './org-market-store.js';
import type { OrgAdapterColumns } from './org-adapter-columns.js';

test('admin and market adapters return the same canonical organization from a migrated member DB', () => {
  const root = mkdtempSync(join(tmpdir(), 'org-adapters-'));
  const path = join(root, 'members.sqlite');
  const db = new Database(path);
  let admin: ReturnType<typeof createOrgAdminStore> | undefined;
  let market: ReturnType<typeof createOrgMarketStore> | undefined;
  try {
    db.exec('CREATE TABLE members (id TEXT PRIMARY KEY)');
    db.query('INSERT INTO members (id) VALUES (?)').run('smoke-member');
    migrateOrgLedger(db);
    const at = '2026-12-01T00:00:00.000Z';
    const ledger = createOrgLedger(db, { assertOpen: () => {}, nowIso: () => at, activeForAuth: () => true });
    const seeded = ledger.createOrg({
      slug: 'smoke-org', displayName: 'Smoke Organization', plan: 'enterprise-custom',
      trialEndsAt: '2027-01-01T00:00:00.000Z', createdBy: 'smoke-fixture',
    });
    ledger.issueOrgSignupCode({ orgId: seeded.id, code: 'SMOKE-CODE' });
    expect(ledger.redeemOrgSignupCode('smoke-member', 'SMOKE-CODE').outcome).toBe('joined');
    ledger.updateOrgStatus(seeded.id, 'grace');
    const expected: OrgAdapterColumns = {
      id: seeded.id, slug: 'smoke-org', plan: 'enterprise-custom',
      trialEndsAt: '2027-01-01T00:00:00.000Z', status: 'grace',
    };
    admin = createOrgAdminStore({ path });
    market = createOrgMarketStore({ dbPath: path });
    expect(admin.getOrg('SMOKE-ORG')).toMatchObject({ ...expected, displayName: 'Smoke Organization', updatedAt: at });
    expect(market.findOrg(seeded.id)).toMatchObject({ ...expected, name: 'Smoke Organization' });
    expect(market.ensureOrg({ slug: seeded.slug, name: 'Ignored on existing org' })).toMatchObject({
      ...expected, name: 'Smoke Organization',
    });
    expect(market.activeOrgsForMember('smoke-member')).toEqual([{ ...expected, name: 'Smoke Organization' }]);

    const created = market.ensureOrg({ slug: 'market-created', name: 'Market Created' });
    expect(admin.getOrg(created.id)).toMatchObject({
      slug: created.slug, displayName: created.name, plan: created.plan, trialEndsAt: created.trialEndsAt, status: created.status,
    });
  } finally {
    market?.close();
    admin?.close();
    db.close();
    rmSync(root, { recursive: true, force: true });
  }
});
