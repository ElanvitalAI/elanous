// ENT-TRIAL-CLOCK (0.4.16 P0 · accelerator · 내부 문서 `ENTERPRISE-SPACE` §3i):
// Enterprise free-trial clock:
//   - Tracks `orgs.plan` and `trial_ends_at` (zero pricing/currency numbers in public code)
//   - Synthesizes idempotent 30 / 7 / 0-day expiry notifications for org admins and ops channel
//   - Enforces post-expiry `grace` (read-only) mode: reads/downloads/installed apps allowed;
//     uploads, market publishes, and new member joins denied fail-closed (never deletes data)
//   - Records `org.plan.changed` transition events on `changeOrgPlan` (`eln members org plan`)

import { Database } from 'bun:sqlite';
import { randomUUID } from 'node:crypto';

export type TrialMilestoneDays = 30 | 7 | 0;

export const TRIAL_NOTIFICATION_MILESTONES_DAYS: readonly TrialMilestoneDays[] = [30, 7, 0]; // Source: 내부 문서 `ENTERPRISE-SPACE` §3i (30/7/0-day alerts)
const MS_PER_DAY = 86_400_000; // Source: 내부 문서 `ENTERPRISE-SPACE` §3i (calendar day conversion)

export type OrgTrialPhase = 'active' | 'grace' | 'paid';

export type OrgSpaceAction =
  | 'bucket-read'
  | 'bucket-download'
  | 'app-open'
  | 'plugin-use'
  | 'bucket-upload'
  | 'market-publish'
  | 'member-join';

const READ_ONLY_SAFE_ACTIONS: ReadonlySet<OrgSpaceAction> = new Set([
  'bucket-read',
  'bucket-download',
  'app-open',
  'plugin-use',
]);

export function effectiveOrgStatus(
  org: Pick<import('./org-ledger.js').OrgRecord, 'plan' | 'status' | 'trialEndsAt'>,
  now: number,
): import('./org-ledger.js').OrgStatus {
  if (org.status === 'active' && org.plan === 'enterprise-trial'
      && org.trialEndsAt && Date.parse(org.trialEndsAt) <= now) return 'grace';
  return org.status;
}

export interface OrgTrialRecord {
  readonly orgId: string;
  readonly slug: string;
  readonly name: string;
  readonly plan: string;
  readonly trialEndsAt: string | null;
  readonly updatedAt: string;
}

export interface TrialStatusSnapshot {
  readonly orgId: string;
  readonly plan: string;
  readonly phase: OrgTrialPhase;
  readonly trialEndsAt: string | null;
  readonly daysRemaining: number | null;
  readonly readOnly: boolean;
  readonly badge: string;
}

export interface TrialNotificationEvent {
  readonly orgId: string;
  readonly slug: string;
  readonly milestoneDays: TrialMilestoneDays;
  readonly trialEndsAt: string;
  readonly channels: readonly ['org-admin-email', 'org-home-badge', 'ops-telegram'];
  readonly message: string;
  readonly emittedAt: string;
}

export interface OrgPlanChangedEvent {
  readonly eventId: string;
  readonly eventType: 'org.plan.changed';
  readonly orgId: string;
  readonly fromPlan: string;
  readonly toPlan: string;
  readonly actor: string;
  readonly reason: string;
  readonly occurredAt: string;
}

export interface TrialOperationDecision {
  readonly allowed: boolean;
  readonly phase: OrgTrialPhase;
  readonly statusCode: 200 | 403;
  readonly reason: string;
}

export class EnterpriseTrialClockStore {
  private readonly db: Database;

  constructor(dbPath = ':memory:') {
    this.db = new Database(dbPath);
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS org_trial_plans (
        org_id TEXT PRIMARY KEY,
        slug TEXT NOT NULL UNIQUE,
        name TEXT NOT NULL,
        plan TEXT NOT NULL,
        trial_ends_at TEXT,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS org_trial_notifications (
        org_id TEXT NOT NULL,
        milestone_days INTEGER NOT NULL,
        trial_ends_at TEXT NOT NULL,
        message TEXT NOT NULL,
        emitted_at TEXT NOT NULL,
        PRIMARY KEY (org_id, milestone_days)
      );
      CREATE TABLE IF NOT EXISTS org_plan_events (
        event_id TEXT PRIMARY KEY,
        event_type TEXT NOT NULL,
        org_id TEXT NOT NULL,
        from_plan TEXT NOT NULL,
        to_plan TEXT NOT NULL,
        actor TEXT NOT NULL,
        reason TEXT NOT NULL,
        occurred_at TEXT NOT NULL
      );
    `);
  }

  close(): void {
    this.db.close();
  }

  registerOrgTrial(input: {
    readonly orgId: string;
    readonly slug: string;
    readonly name: string;
    readonly plan?: string;
    readonly trialEndsAt: string | null;
    readonly now?: Date;
  }): OrgTrialRecord {
    const plan = input.plan ?? 'enterprise-trial';
    if (plan === 'enterprise-trial' && (!input.trialEndsAt || !Number.isFinite(Date.parse(input.trialEndsAt)))) {
      throw new Error('enterprise-trial requires a valid ISO trialEndsAt timestamp');
    }
    const updatedAt = (input.now ?? new Date()).toISOString();
    this.db
      .prepare(
        `INSERT INTO org_trial_plans (org_id, slug, name, plan, trial_ends_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(org_id) DO UPDATE SET
           slug = excluded.slug,
           name = excluded.name,
           plan = excluded.plan,
           trial_ends_at = excluded.trial_ends_at,
           updated_at = excluded.updated_at`,
      )
      .run(input.orgId, input.slug, input.name, plan, input.trialEndsAt, updatedAt);
    return {
      orgId: input.orgId,
      slug: input.slug,
      name: input.name,
      plan,
      trialEndsAt: input.trialEndsAt,
      updatedAt,
    };
  }

  getOrg(orgId: string): OrgTrialRecord | null {
    const row = this.db
      .prepare('SELECT org_id, slug, name, plan, trial_ends_at, updated_at FROM org_trial_plans WHERE org_id = ?')
      .get(orgId) as {
        org_id: string;
        slug: string;
        name: string;
        plan: string;
        trial_ends_at: string | null;
        updated_at: string;
      } | null;
    if (!row) return null;
    return {
      orgId: row.org_id,
      slug: row.slug,
      name: row.name,
      plan: row.plan,
      trialEndsAt: row.trial_ends_at,
      updatedAt: row.updated_at,
    };
  }

  /** Evaluates active vs grace (read-only) vs paid status for an organization at `now`. */
  evaluateStatus(orgId: string, now = new Date()): TrialStatusSnapshot {
    const org = this.getOrg(orgId);
    if (!org) throw new Error(`unknown organization: ${orgId}`);

    if (org.plan !== 'enterprise-trial' || !org.trialEndsAt) {
      return {
        orgId: org.orgId,
        plan: org.plan,
        phase: 'paid',
        trialEndsAt: org.trialEndsAt,
        daysRemaining: null,
        readOnly: false,
        badge: `Plan: ${org.plan}`,
      };
    }

    const endMs = Date.parse(org.trialEndsAt);
    const diffMs = endMs - now.getTime();
    if (diffMs <= 0) {
      return {
        orgId: org.orgId,
        plan: org.plan,
        phase: 'grace',
        trialEndsAt: org.trialEndsAt,
        daysRemaining: 0,
        readOnly: true,
        badge: 'Trial ended (Grace · Read-only)',
      };
    }

    const daysRemaining = Math.ceil(diffMs / MS_PER_DAY);
    return {
      orgId: org.orgId,
      plan: org.plan,
      phase: 'active',
      trialEndsAt: org.trialEndsAt,
      daysRemaining,
      readOnly: false,
      badge: `Free trial · ${daysRemaining}d left`,
    };
  }

  /** Enforces `grace` read-only boundaries: reads/downloads/apps pass; uploads/publishes/new members return 403. */
  checkOperation(orgId: string, action: OrgSpaceAction, now = new Date()): TrialOperationDecision {
    const status = this.evaluateStatus(orgId, now);
    if (status.phase !== 'grace') {
      return { allowed: true, phase: status.phase, statusCode: 200, reason: `${status.phase}-allowed` };
    }
    if (READ_ONLY_SAFE_ACTIONS.has(action)) {
      return { allowed: true, phase: 'grace', statusCode: 200, reason: 'grace-read-only-permitted' };
    }
    return {
      allowed: false,
      phase: 'grace',
      statusCode: 403,
      reason: `trial-grace-read-only: ${action} is disabled until plan transition`,
    };
  }

  /**
   * Emits due 30-day, 7-day, and 0-day trial notifications for all `enterprise-trial` orgs.
   * Deduplicated per `(org_id, milestone_days)` so re-runs never spam duplicate alerts.
   */
  emitDueNotifications(now = new Date()): TrialNotificationEvent[] {
    const rows = this.db
      .prepare('SELECT org_id, slug, name, plan, trial_ends_at FROM org_trial_plans WHERE plan = ? AND trial_ends_at IS NOT NULL')
      .all('enterprise-trial') as Array<{
        org_id: string;
        slug: string;
        name: string;
        plan: string;
        trial_ends_at: string;
      }>;

    const already = new Set(
      (this.db.prepare('SELECT org_id, milestone_days FROM org_trial_notifications').all() as Array<{
        org_id: string;
        milestone_days: number;
      }>).map((r) => `${r.org_id}:${r.milestone_days}`),
    );

    const emitted: TrialNotificationEvent[] = [];
    const insert = this.db.prepare(
      `INSERT INTO org_trial_notifications (org_id, milestone_days, trial_ends_at, message, emitted_at)
       VALUES (?, ?, ?, ?, ?)`,
    );

    for (const org of rows) {
      const endMs = Date.parse(org.trial_ends_at);
      if (!Number.isFinite(endMs)) continue;
      const diffMs = endMs - now.getTime();
      const remainingDays = diffMs <= 0 ? 0 : Math.ceil(diffMs / MS_PER_DAY);

      for (const milestone of TRIAL_NOTIFICATION_MILESTONES_DAYS) {
        if (remainingDays > milestone) continue;
        const key = `${org.org_id}:${milestone}`;
        if (already.has(key)) continue;

        const message = milestone === 0
          ? `${org.name} (${org.slug}) free trial expired at ${org.trial_ends_at}; workspace entered grace (read-only).`
          : `${org.name} (${org.slug}) free trial ends in <=${milestone} days (${org.trial_ends_at}).`;
        const emittedAt = now.toISOString();
        insert.run(org.org_id, milestone, org.trial_ends_at, message, emittedAt);
        already.add(key);
        emitted.push({
          orgId: org.org_id,
          slug: org.slug,
          milestoneDays: milestone,
          trialEndsAt: org.trial_ends_at,
          channels: ['org-admin-email', 'org-home-badge', 'ops-telegram'],
          message,
          emittedAt,
        });
      }
    }

    return emitted;
  }

  /** Transitions an org's plan (`eln members org plan <org> <plan>`) and appends one `org.plan.changed` event row. */
  changeOrgPlan(input: {
    readonly orgId: string;
    readonly nextPlan: string;
    readonly actor: string;
    readonly reason?: string;
    readonly nextTrialEndsAt?: string | null;
    readonly now?: Date;
  }): OrgPlanChangedEvent {
    const org = this.getOrg(input.orgId);
    if (!org) throw new Error(`unknown organization: ${input.orgId}`);
    const nextPlan = input.nextPlan.trim();
    if (!nextPlan) throw new Error('nextPlan must be non-empty');
    if (nextPlan === org.plan) throw new Error(`organization ${input.orgId} is already on plan ${nextPlan}`);

    const occurredAt = (input.now ?? new Date()).toISOString();
    const nextTrialEndsAt = input.nextTrialEndsAt !== undefined
      ? input.nextTrialEndsAt
      : nextPlan === 'enterprise-trial'
        ? org.trialEndsAt
        : null;

    const event: OrgPlanChangedEvent = {
      eventId: `ev-${randomUUID()}`,
      eventType: 'org.plan.changed',
      orgId: org.orgId,
      fromPlan: org.plan,
      toPlan: nextPlan,
      actor: input.actor.trim() || 'admin',
      reason: input.reason?.trim() || 'plan transition',
      occurredAt,
    };

    const tx = this.db.transaction(() => {
      this.db
        .prepare('UPDATE org_trial_plans SET plan = ?, trial_ends_at = ?, updated_at = ? WHERE org_id = ?')
        .run(nextPlan, nextTrialEndsAt, occurredAt, org.orgId);
      this.db
        .prepare(
          `INSERT INTO org_plan_events (event_id, event_type, org_id, from_plan, to_plan, actor, reason, occurred_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(event.eventId, event.eventType, event.orgId, event.fromPlan, event.toPlan, event.actor, event.reason, event.occurredAt);
    });
    tx();
    return event;
  }

  listPlanEvents(orgId?: string): OrgPlanChangedEvent[] {
    const rows = (orgId
      ? this.db
          .prepare('SELECT event_id, event_type, org_id, from_plan, to_plan, actor, reason, occurred_at FROM org_plan_events WHERE org_id = ? ORDER BY occurred_at ASC')
          .all(orgId)
      : this.db
          .prepare('SELECT event_id, event_type, org_id, from_plan, to_plan, actor, reason, occurred_at FROM org_plan_events ORDER BY occurred_at ASC')
          .all()) as Array<{
            event_id: string;
            event_type: 'org.plan.changed';
            org_id: string;
            from_plan: string;
            to_plan: string;
            actor: string;
            reason: string;
            occurred_at: string;
          }>;
    return rows.map((row) => ({
      eventId: row.event_id,
      eventType: row.event_type,
      orgId: row.org_id,
      fromPlan: row.from_plan,
      toPlan: row.to_plan,
      actor: row.actor,
      reason: row.reason,
      occurredAt: row.occurred_at,
    }));
  }
}
