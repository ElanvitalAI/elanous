import { Database } from 'bun:sqlite';
import { deepStrictEqual } from 'node:assert';
import { join } from 'node:path';
import { createOrgAdminStore } from '../../../nexus/members/org-admin-store.js';
import { migrateOrgLedger } from '../../../nexus/members/org-ledger.js';
import { createOrgMarketStore } from '../../../nexus/members/org-market-store.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ENT-LEDGER-UNIFY-7',
  title: 'Enterprise adapters agree on canonical organization columns',
  async run(ctx) {
    const path = join(ctx.universeRoot, 'members.sqlite');
    const db = new Database(path);
    let admin: ReturnType<typeof createOrgAdminStore> | undefined;
    let market: ReturnType<typeof createOrgMarketStore> | undefined;
    try {
      db.exec('CREATE TABLE members (id TEXT PRIMARY KEY)');
      migrateOrgLedger(db);
      const at = '2026-12-01T00:00:00.000Z';
      const expected = {
        id: 'org_scene',
        slug: 'scene-org', displayName: 'Scene Organization', plan: 'enterprise-custom',
        trialEndsAt: '2027-01-01T00:00:00.000Z', status: 'grace',
      } as const;
      const columns = db.query<{ name: string }, []>('PRAGMA table_info(orgs)').all();
      const hasUpdatedAt = columns.some(column => column.name === 'updated_at');
      db.query(`
        INSERT INTO orgs (id, slug, display_name, plan, trial_ends_at, status, created_by, created_at${hasUpdatedAt ? ', updated_at' : ''})
        VALUES (?, ?, ?, ?, ?, ?, ?, ?${hasUpdatedAt ? ', ?' : ''})
      `).run(expected.id, expected.slug, expected.displayName, expected.plan, expected.trialEndsAt, expected.status, 'sim-fixture', at, ...(hasUpdatedAt ? [at] : []));
      ctx.recorder.event('enterprise.organization.migrated', { id: expected.id, slug: expected.slug });

      admin = createOrgAdminStore({ path });
      market = createOrgMarketStore({ dbPath: path });
      const adminOrg = admin.getOrg(expected.slug);
      const marketOrg = market.findOrg(expected.id);
      if (!adminOrg || !marketOrg) throw new Error('Both adapters must resolve the seeded organization');
      const adminFields = {
        id: adminOrg.id, slug: adminOrg.slug, displayName: adminOrg.displayName,
        plan: adminOrg.plan, trialEndsAt: adminOrg.trialEndsAt, status: adminOrg.status,
      };
      const { name, ...marketColumns } = marketOrg;
      const marketFields = { ...marketColumns, displayName: name };
      ctx.recorder.event('enterprise.organization.admin-read', adminFields);
      ctx.recorder.event('enterprise.organization.market-read', marketFields);

      deepStrictEqual(adminFields, expected);
      deepStrictEqual(marketFields, adminFields);
      return { ok: true };
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      ctx.recorder.event('enterprise.organization.adapter-failure', { reason });
      return { ok: false, reason, diff: reason };
    } finally {
      market?.close();
      admin?.close();
      db.close();
    }
  },
}];
