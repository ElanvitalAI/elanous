// ENT-TRIAL-CLOCK (0.4.16 P0 · accelerator · 내부 문서 `ENTERPRISE-SPACE` §3i):
// Verifies:
//   1. Synthetic 30 / 7 / 0-day trial expiry notifications emit exactly once per milestone.
//   2. Post-expiry `grace` phase allows read/download/app-open/plugin-use and returns 403 for
//      bucket-upload, market-publish, and member-join without deleting data.
//   3. `changeOrgPlan` transitions `enterprise-trial` -> paid plan, records 1 `org.plan.changed`
//      event row, and immediately restores write operations.

import { afterEach, describe, expect, test } from 'bun:test';
import { EnterpriseTrialClockStore } from './enterprise-trial-clock.js';

const stores: EnterpriseTrialClockStore[] = [];
afterEach(() => {
  while (stores.length > 0) stores.pop()!.close();
});

function makeStore(): EnterpriseTrialClockStore {
  const s = new EnterpriseTrialClockStore(':memory:');
  stores.push(s);
  return s;
}

describe('ENT-TRIAL-CLOCK (0.4.16 P0): 30/7/0-day alerts, grace read-only gate & org.plan.changed transition', () => {
  test('emits synthetic 30, 7, and 0-day alerts idempotently, enforces grace read-only gate, and transitions via org.plan.changed', () => {
    const store = makeStore();
    const trialEndsAt = '2027-06-30T23:59:59+09:00';
    store.registerOrgTrial({
      orgId: 'org-k',
      slug: 'customer-k',
      name: 'Customer K',
      plan: 'enterprise-trial',
      trialEndsAt,
      now: new Date('2027-01-01T00:00:00+09:00'),
    });

    // 1. 45 days before expiry: active, 0 alerts, all operations allowed
    const d45 = new Date('2027-05-16T09:00:00+09:00');
    expect(store.evaluateStatus('org-k', d45)).toMatchObject({ phase: 'active', readOnly: false });
    expect(store.emitDueNotifications(d45)).toEqual([]);
    expect(store.checkOperation('org-k', 'bucket-upload', d45).allowed).toBe(true);

    // 2. 30 days before expiry: emits 30-day alert once; re-run emits 0
    const d30 = new Date('2027-06-01T09:00:00+09:00');
    const alerts30 = store.emitDueNotifications(d30);
    expect(alerts30.map((a) => a.milestoneDays)).toEqual([30]);
    expect(alerts30[0]!.channels).toEqual(['org-admin-email', 'org-home-badge', 'ops-telegram']);
    expect(store.emitDueNotifications(d30)).toEqual([]);

    // 3. 7 days before expiry: emits 7-day alert once
    const d7 = new Date('2027-06-24T09:00:00+09:00');
    const alerts7 = store.emitDueNotifications(d7);
    expect(alerts7.map((a) => a.milestoneDays)).toEqual([7]);
    expect(store.emitDueNotifications(d7)).toEqual([]);

    // 4. After expiry: emits 0-day alert and enters `grace` (read-only)
    const afterEnd = new Date('2027-07-01T00:05:00+09:00');
    const alerts0 = store.emitDueNotifications(afterEnd);
    expect(alerts0.map((a) => a.milestoneDays)).toEqual([0]);
    expect(alerts0[0]!.message).toContain('grace (read-only)');
    expect(store.emitDueNotifications(afterEnd)).toEqual([]);

    const graceStatus = store.evaluateStatus('org-k', afterEnd);
    expect(graceStatus).toMatchObject({ phase: 'grace', readOnly: true, daysRemaining: 0 });

    // Grace permits read/download/app-open/plugin-use
    expect(store.checkOperation('org-k', 'bucket-read', afterEnd)).toMatchObject({ allowed: true, statusCode: 200 });
    expect(store.checkOperation('org-k', 'bucket-download', afterEnd)).toMatchObject({ allowed: true, statusCode: 200 });
    expect(store.checkOperation('org-k', 'app-open', afterEnd)).toMatchObject({ allowed: true, statusCode: 200 });
    expect(store.checkOperation('org-k', 'plugin-use', afterEnd)).toMatchObject({ allowed: true, statusCode: 200 });

    // Grace denies bucket-upload, market-publish, member-join with 403
    expect(store.checkOperation('org-k', 'bucket-upload', afterEnd)).toMatchObject({ allowed: false, statusCode: 403 });
    expect(store.checkOperation('org-k', 'market-publish', afterEnd)).toMatchObject({ allowed: false, statusCode: 403 });
    expect(store.checkOperation('org-k', 'member-join', afterEnd)).toMatchObject({ allowed: false, statusCode: 403 });

    // 5. Plan transition (`eln members org plan`): records 1 `org.plan.changed` event and restores writes immediately
    const transitionTime = new Date('2027-07-02T10:00:00+09:00');
    const event = store.changeOrgPlan({
      orgId: 'org-k',
      nextPlan: 'enterprise-standard',
      actor: 'platform-admin',
      reason: 'converted after 6-month trial',
      now: transitionTime,
    });
    expect(event).toMatchObject({
      eventType: 'org.plan.changed',
      orgId: 'org-k',
      fromPlan: 'enterprise-trial',
      toPlan: 'enterprise-standard',
      actor: 'platform-admin',
    });

    const events = store.listPlanEvents('org-k');
    expect(events).toHaveLength(1);
    expect(events[0]!.eventType).toBe('org.plan.changed');

    expect(store.evaluateStatus('org-k', transitionTime)).toMatchObject({ phase: 'paid', readOnly: false, plan: 'enterprise-standard' });
    expect(store.checkOperation('org-k', 'bucket-upload', transitionTime)).toMatchObject({ allowed: true, statusCode: 200 });
    expect(store.checkOperation('org-k', 'market-publish', transitionTime)).toMatchObject({ allowed: true, statusCode: 200 });
  });
});
