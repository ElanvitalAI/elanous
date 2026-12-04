import { Database } from 'bun:sqlite';
import { join } from 'node:path';
import { createMemberStore } from '../../../nexus/members/member-store.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ENT-ORG-LEDGER',
  title: 'Enterprise ledger migrations and org signup validation preserve event and referral behavior',
  async run(ctx) {
    const path = join(ctx.universeRoot, 'members.sqlite');
    const store = createMemberStore({ path });
    const db = new Database(path);
    try {
      ctx.recorder.step('four-ledger-tables');
      const expected: Record<string, string[]> = {
        orgs: ['id', 'slug', 'display_name', 'plan', 'trial_ends_at', 'status', 'settings_json', 'created_by', 'created_at'],
        org_memberships: ['org_id', 'member_id', 'role', 'via_code', 'joined_at', 'left_at'],
        org_signup_codes: ['code', 'org_id', 'starts_at', 'ends_at', 'max_uses', 'revoked_at', 'created_at'],
        org_signup_requests: ['id', 'member_id', 'company_name', 'contact_note', 'status', 'created_at', 'updated_at'],
      };
      for (const [table, columns] of Object.entries(expected)) {
        const actual = (db.query(`PRAGMA table_info(${table})`).all() as { name: string }[]).map(row => row.name);
        ctx.recorder.event('ledger.table', { table, columns: actual });
        if (columns.some(column => !actual.includes(column))) return { ok: false, diff: `four-ledger-tables: ${table} missing required columns`, reason: 'four-ledger-tables' };
      }
      const member = store.register({ sub: 'fixture-sub', email: 'fixture@example.com', emailVerified: true, name: 'Fixture' }, { consents: { privacy: 'v1', terms: 'v1' } }, '2026-12-01T00:00:00.000Z', false);
      db.query('INSERT INTO member_referral_codes (code, member_id, created_at) VALUES (?, ?, ?)').run('REFERRAL-FIXTURE', member.id, '2026-12-01T00:00:00.000Z');
      const org = store.createOrg({ slug: 'fixture-org', displayName: 'Fixture Org', createdBy: 'admin' }, '2026-12-01T00:00:00.000Z');
      store.issueOrgSignupCode({ orgId: org.id, code: 'ORG-FIXTURE', startsAt: '2026-12-01T00:00:00.000Z', endsAt: '2027-01-01T00:00:00.000Z' }, '2026-12-01T00:00:00.000Z');
      const at = '2026-12-10T00:00:00.000Z';
      ctx.recorder.step('org-code-validation');
      const validOrg = store.validateCode('ORG-FIXTURE', 'org', at);
      const invalidOrg = store.validateCode('ORG-MISSING', 'org', at);
      ctx.recorder.event('ledger.org-validation', { validOrg, invalidOrg });
      if (!validOrg.valid || validOrg.kind !== 'org' || validOrg.orgSlug !== 'fixture-org' || validOrg.orgDisplayName !== 'Fixture Org' || validOrg.referredReward !== null || invalidOrg.valid || invalidOrg.reason !== 'invalid') return { ok: false, diff: 'org-code-validation: valid org code or invalid code returned wrong result', reason: 'org-code-validation' };
      if (org.settings.appApprovalRequired !== false) return { ok: false, diff: 'org-settings: approval must default to false', reason: 'org-settings' };
      store.provisionEventCode({ code: 'EVENT-FIXTURE', maxUses: 5, startsAt: '2026-12-01T00:00:00.000Z', endsAt: '2027-01-01T00:00:00.000Z' });
      ctx.recorder.step('event-referral-regressions');
      const event = store.validateCode('EVENT-FIXTURE', 'event', at);
      const missingEvent = store.validateCode('EVENT-MISSING', 'event', at);
      const referral = store.validateCode('REFERRAL-FIXTURE', 'referral', at);
      const missingReferral = store.validateCode('REFERRAL-MISSING', 'referral', at);
      const regressions = Number(!event.valid || event.kind !== 'event' || event.referredReward !== null || event.benefit !== 'non-monetary')
        + Number(missingEvent.valid || missingEvent.reason !== 'invalid')
        + Number(!referral.valid || referral.kind !== 'referral' || referral.referredReward !== 'none')
        + Number(missingReferral.valid || missingReferral.reason !== 'invalid');
      ctx.recorder.event('ledger.event-referral', { event, missingEvent, referral, missingReferral, regressions });
      if (regressions !== 0) return { ok: false, diff: `event-referral-regressions: expected 0, got ${regressions}`, reason: 'event-referral-regressions' };
      return { ok: true };
    } finally {
      db.close();
      store.close();
    }
  },
}];
