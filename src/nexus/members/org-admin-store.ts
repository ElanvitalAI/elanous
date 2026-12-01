// ENT-ADMIN-CLI (0.4.5 P0 · ENTERPRISE-SPACE.md §3b, §3i): platform-admin enterprise org ledger store & auth guard.
// Reuses the existing members SQLite database (<nexusRootDir>/members/members.sqlite) and the existing reserved
// platform-owner email sha256 pin (`ELANOUS_RESERVED_JOOSUNG_GOOGLE_EMAIL_SHA256`) with constant-time comparison.
// No price numbers or quota defaults are hardcoded here; plan rows carry entitlements in `member_plan_catalog`.
import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { Database } from 'bun:sqlite';
import { chmodSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { nexusRootDir } from '../paths.js';

export type OrgStatus = 'active' | 'grace' | 'suspended';
export type OrgMemberRole = 'member' | 'org-admin';
export type OrgSignupRequestStatus = 'pending' | 'created' | 'declined';

export interface OrgRecord {
  readonly id: string;
  readonly slug: string;
  readonly displayName: string;
  readonly plan: string;
  readonly trialEndsAt: string | null;
  readonly status: OrgStatus;
  readonly settings: Readonly<Record<string, unknown>>;
  readonly createdBy: string;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface OrgSummary extends OrgRecord {
  readonly memberCount: number;
  readonly activeCodeCount: number;
}

export interface OrgSignupCodeRecord {
  readonly code: string;
  readonly orgId: string;
  readonly startsAt: string | null;
  readonly endsAt: string | null;
  readonly maxUses: number | null;
  readonly usesCount: number;
  readonly revokedAt: string | null;
  readonly createdAt: string;
  readonly createdBy: string;
}

export interface OrgMembershipRecord {
  readonly orgId: string;
  readonly memberId: string;
  readonly role: OrgMemberRole;
  readonly viaCode: string | null;
  readonly joinedAt: string;
  readonly leftAt: string | null;
  readonly memberEmail: string | null;
  readonly memberName: string | null;
}

export interface OrgSignupRequestRecord {
  readonly id: string;
  readonly memberId: string;
  readonly companyName: string;
  readonly contactNote: string | null;
  readonly status: OrgSignupRequestStatus;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly memberEmail: string | null;
  readonly memberName: string | null;
}

export interface OrgEventRecord {
  readonly id: string;
  readonly orgId: string;
  readonly eventType: string;
  readonly payload: Readonly<Record<string, unknown>>;
  readonly actorEmailSha256: string;
  readonly createdAt: string;
}

export type PlatformAdminAuthResult =
  | { readonly ok: true; readonly actorEmailSha256: string }
  | { readonly ok: false; readonly reason: 'admin-hash-unconfigured' | 'admin-hash-invalid' | 'actor-email-required' | 'not-platform-admin'; readonly message: string };

export const PLATFORM_ADMIN_HASH_ENV = 'ELANOUS_RESERVED_JOOSUNG_GOOGLE_EMAIL_SHA256';
export const PLATFORM_ADMIN_EMAIL_ENV = 'ELANOUS_MEMBER_ADMIN_EMAIL';

const SLUG_RE = /^[a-z0-9][a-z0-9-]{1,47}$/;
const PLAN_RE = /^[a-z0-9][a-z0-9._-]{1,63}$/;
const CODE_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{3,63}$/;
const SHA256_HEX_RE = /^[a-f0-9]{64}$/;
const DATE_ONLY_RE = /^\d{4}-\d{2}-\d{2}$/;

export function sha256Email(email: string): string {
  return createHash('sha256').update(email.trim().toLowerCase()).digest('hex');
}

/**
 * Fail-closed platform-admin verification reusing `ELANOUS_RESERVED_JOOSUNG_GOOGLE_EMAIL_SHA256`.
 * Never echoes raw emails or expected digests in error messages.
 */
export function verifyPlatformAdmin(options: {
  readonly actorEmail?: string;
  readonly reservedOwnerHash?: string;
  readonly env?: NodeJS.ProcessEnv;
} = {}): PlatformAdminAuthResult {
  const env = options.env ?? process.env;
  const expected = (options.reservedOwnerHash ?? env[PLATFORM_ADMIN_HASH_ENV])?.trim();
  if (!expected) {
    return {
      ok: false,
      reason: 'admin-hash-unconfigured',
      message: `platform admin refused: ${PLATFORM_ADMIN_HASH_ENV} is not configured`,
    };
  }
  if (!SHA256_HEX_RE.test(expected)) {
    return {
      ok: false,
      reason: 'admin-hash-invalid',
      message: `platform admin refused: ${PLATFORM_ADMIN_HASH_ENV} must be a 64-char lowercase sha256 hex digest`,
    };
  }
  const actorEmail = (options.actorEmail ?? env[PLATFORM_ADMIN_EMAIL_ENV])?.trim();
  if (!actorEmail) {
    return {
      ok: false,
      reason: 'actor-email-required',
      message: `platform admin refused: supply --as-email or set ${PLATFORM_ADMIN_EMAIL_ENV}`,
    };
  }
  const actualHex = sha256Email(actorEmail);
  const ok = timingSafeEqual(Buffer.from(actualHex, 'hex'), Buffer.from(expected, 'hex'));
  if (!ok) {
    return {
      ok: false,
      reason: 'not-platform-admin',
      message: 'platform admin refused: caller email does not match reserved platform owner digest',
    };
  }
  return { ok: true, actorEmailSha256: actualHex };
}

/** Normalize YYYY-MM-DD (KST end-of-day) or ISO-8601 datetime string. Returns null on invalid date. */
export function normalizeAdminDate(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (DATE_ONLY_RE.test(trimmed)) {
    const candidate = `${trimmed}T23:59:59+09:00`;
    const ms = Date.parse(candidate);
    if (!Number.isFinite(ms)) return null;
    // Reject impossible calendar dates like 2027-02-31 that JS Date rolls over.
    const [y, m, d] = trimmed.split('-').map(Number);
    const check = new Date(Date.UTC(y!, m! - 1, d!));
    if (check.getUTCFullYear() !== y || check.getUTCMonth() !== m! - 1 || check.getUTCDate() !== d) return null;
    return candidate;
  }
  const ms = Date.parse(trimmed);
  if (!Number.isFinite(ms)) return null;
  return trimmed;
}

export function defaultMembersSqlitePath(): string {
  return join(nexusRootDir(), 'members', 'members.sqlite');
}

export interface OrgAdminStore {
  createOrg(input: {
    readonly slug: string;
    readonly displayName: string;
    readonly plan: string;
    readonly trialEndsAt?: string | null;
    readonly actorEmailSha256: string;
  }): OrgRecord;
  getOrg(orgRef: string): OrgRecord | null;
  listOrgs(): OrgSummary[];
  issueSignupCode(input: {
    readonly orgRef: string;
    readonly maxUses?: number | null;
    readonly startsAt?: string | null;
    readonly endsAt?: string | null;
    readonly code?: string;
    readonly actorEmailSha256: string;
  }): { readonly org: OrgRecord; readonly code: OrgSignupCodeRecord };
  listSignupCodes(orgRef: string): OrgSignupCodeRecord[];
  listMembers(orgRef: string): OrgMembershipRecord[];
  addOrgAdmin(input: {
    readonly orgRef: string;
    readonly memberId: string;
    readonly actorEmailSha256: string;
  }): { readonly org: OrgRecord; readonly membership: OrgMembershipRecord };
  setOrgPlan(input: {
    readonly orgRef: string;
    readonly plan: string;
    readonly trialEndsAt?: string | null;
    readonly status?: OrgStatus;
    readonly actorEmailSha256: string;
  }): { readonly before: OrgRecord; readonly after: OrgRecord; readonly event: OrgEventRecord };
  listSignupRequests(status?: OrgSignupRequestStatus): OrgSignupRequestRecord[];
  listEvents(orgRef: string): OrgEventRecord[];
  close(): void;
}

function parseSettings(raw: string): Readonly<Record<string, unknown>> {
  try {
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

function rowToOrg(row: {
  id: string;
  slug: string;
  display_name: string;
  plan: string;
  trial_ends_at: string | null;
  status: string;
  settings_json: string;
  created_by: string;
  created_at: string;
  updated_at: string;
}): OrgRecord {
  return {
    id: row.id,
    slug: row.slug,
    displayName: row.display_name,
    plan: row.plan,
    trialEndsAt: row.trial_ends_at,
    status: (row.status as OrgStatus) || 'active',
    settings: parseSettings(row.settings_json),
    createdBy: row.created_by,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function generateOrgCode(slug: string): string {
  const prefix = slug.replace(/[^a-z0-9]/gi, '').toUpperCase().slice(0, 8) || 'ORG';
  const suffix = randomBytes(4).toString('hex').toUpperCase();
  return `ORG-${prefix}-${suffix}`;
}

export function createOrgAdminStore(options: {
  readonly path?: string;
  readonly now?: () => number;
} = {}): OrgAdminStore {
  const dbPath = options.path ?? defaultMembersSqlitePath();
  if (dbPath !== ':memory:') {
    mkdirSync(dirname(dbPath), { recursive: true, mode: 0o700 });
  }
  const db = new Database(dbPath, { create: true });
  if (dbPath !== ':memory:') chmodSync(dbPath, 0o600);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');

  const nowIso = () => new Date((options.now ?? Date.now)()).toISOString();

  db.exec(`
    CREATE TABLE IF NOT EXISTS orgs (
      id TEXT PRIMARY KEY,
      slug TEXT NOT NULL UNIQUE COLLATE NOCASE,
      display_name TEXT NOT NULL,
      plan TEXT NOT NULL,
      trial_ends_at TEXT,
      status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active', 'grace', 'suspended')),
      settings_json TEXT NOT NULL DEFAULT '{"appApprovalRequired":false}',
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS org_memberships (
      org_id TEXT NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
      member_id TEXT NOT NULL,
      role TEXT NOT NULL DEFAULT 'member' CHECK(role IN ('member', 'org-admin')),
      via_code TEXT,
      joined_at TEXT NOT NULL,
      left_at TEXT,
      PRIMARY KEY (org_id, member_id)
    );
    CREATE INDEX IF NOT EXISTS org_memberships_member ON org_memberships(member_id, left_at);
    CREATE TABLE IF NOT EXISTS org_signup_codes (
      code TEXT PRIMARY KEY COLLATE BINARY,
      org_id TEXT NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
      starts_at TEXT,
      ends_at TEXT,
      max_uses INTEGER CHECK(max_uses IS NULL OR max_uses > 0),
      uses_count INTEGER NOT NULL DEFAULT 0 CHECK(uses_count >= 0),
      revoked_at TEXT,
      created_at TEXT NOT NULL,
      created_by TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS org_signup_codes_org ON org_signup_codes(org_id, revoked_at);
    CREATE TABLE IF NOT EXISTS org_signup_requests (
      id TEXT PRIMARY KEY,
      member_id TEXT NOT NULL,
      company_name TEXT NOT NULL,
      contact_note TEXT,
      status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending', 'created', 'declined')),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS org_signup_requests_status ON org_signup_requests(status, created_at);
    CREATE TABLE IF NOT EXISTS org_events (
      id TEXT PRIMARY KEY,
      org_id TEXT NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
      event_type TEXT NOT NULL,
      payload_json TEXT NOT NULL,
      actor_email_sha256 TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS org_events_org ON org_events(org_id, created_at);
  `);

  const hasTable = (name: string): boolean => {
    const r = db.query("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?").get(name) as { name: string } | null;
    return r !== null;
  };

  const ensurePlanCatalogRow = (plan: string): void => {
    if (!hasTable('member_plan_catalog')) return;
    db.query('INSERT OR IGNORE INTO member_plan_catalog (plan, entitlements_json) VALUES (?, ?)').run(plan, '{}');
  };

  const findOrg = (orgRef: string): OrgRecord | null => {
    const trimmed = orgRef.trim();
    if (!trimmed) return null;
    const row = db
      .query(
        'SELECT id, slug, display_name, plan, trial_ends_at, status, settings_json, created_by, created_at, updated_at FROM orgs WHERE id = ? OR slug = ? COLLATE NOCASE',
      )
      .get(trimmed, trimmed) as Parameters<typeof rowToOrg>[0] | null;
    return row ? rowToOrg(row) : null;
  };

  const appendEvent = (
    orgId: string,
    eventType: string,
    payload: Readonly<Record<string, unknown>>,
    actorEmailSha256: string,
    at: string,
  ): OrgEventRecord => {
    const id = `oev_${randomUUID().replace(/-/g, '').slice(0, 16)}`;
    db.query(
      'INSERT INTO org_events (id, org_id, event_type, payload_json, actor_email_sha256, created_at) VALUES (?, ?, ?, ?, ?, ?)',
    ).run(id, orgId, eventType, JSON.stringify(payload), actorEmailSha256, at);
    return { id, orgId, eventType, payload, actorEmailSha256, createdAt: at };
  };

  return {
    createOrg(input) {
      const slug = input.slug.trim().toLowerCase();
      if (!SLUG_RE.test(slug)) {
        throw new Error(`invalid org slug '${input.slug}' (must match lowercase alphanumeric/hyphen, 2..48 chars)`);
      }
      const displayName = input.displayName.trim();
      if (!displayName) throw new Error('org display name is required');
      const plan = input.plan.trim();
      if (!PLAN_RE.test(plan)) throw new Error(`invalid plan name '${input.plan}'`);
      let trialEndsAt: string | null = null;
      if (input.trialEndsAt !== undefined && input.trialEndsAt !== null && input.trialEndsAt !== '') {
        const normalized = normalizeAdminDate(input.trialEndsAt);
        if (!normalized) throw new Error(`invalid trial date '${input.trialEndsAt}'`);
        trialEndsAt = normalized;
      }
      if (findOrg(slug)) throw new Error(`org slug '${slug}' already exists`);

      const at = nowIso();
      const id = `org_${randomUUID().replace(/-/g, '').slice(0, 12)}`;
      ensurePlanCatalogRow(plan);
      const settingsJson = JSON.stringify({ appApprovalRequired: false });
      db.query(
        `INSERT INTO orgs (id, slug, display_name, plan, trial_ends_at, status, settings_json, created_by, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 'active', ?, ?, ?, ?)`,
      ).run(id, slug, displayName, plan, trialEndsAt, settingsJson, input.actorEmailSha256, at, at);
      appendEvent(id, 'org.created', { slug, displayName, plan, trialEndsAt }, input.actorEmailSha256, at);
      return findOrg(id)!;
    },

    getOrg(orgRef) {
      return findOrg(orgRef);
    },

    listOrgs() {
      const rows = db
        .query(
          `SELECT o.id, o.slug, o.display_name, o.plan, o.trial_ends_at, o.status, o.settings_json, o.created_by, o.created_at, o.updated_at,
                  (SELECT COUNT(*) FROM org_memberships m WHERE m.org_id = o.id AND m.left_at IS NULL) AS member_count,
                  (SELECT COUNT(*) FROM org_signup_codes c WHERE c.org_id = o.id AND c.revoked_at IS NULL) AS active_code_count
           FROM orgs o
           ORDER BY o.created_at ASC, o.slug ASC`,
        )
        .all() as Array<Parameters<typeof rowToOrg>[0] & { member_count: number; active_code_count: number }>;
      return rows.map(r => ({
        ...rowToOrg(r),
        memberCount: Number(r.member_count ?? 0),
        activeCodeCount: Number(r.active_code_count ?? 0),
      }));
    },

    issueSignupCode(input) {
      const org = findOrg(input.orgRef);
      if (!org) throw new Error(`org not found: ${input.orgRef}`);
      let maxUses: number | null = null;
      if (input.maxUses !== undefined && input.maxUses !== null) {
        if (!Number.isSafeInteger(input.maxUses) || input.maxUses < 1) {
          throw new Error(`invalid max-uses '${String(input.maxUses)}' (must be integer >= 1)`);
        }
        maxUses = input.maxUses;
      }
      let startsAt: string | null = null;
      if (input.startsAt) {
        const normalized = normalizeAdminDate(input.startsAt);
        if (!normalized) throw new Error(`invalid starts-at date '${input.startsAt}'`);
        startsAt = normalized;
      }
      let endsAt: string | null = null;
      if (input.endsAt) {
        const normalized = normalizeAdminDate(input.endsAt);
        if (!normalized) throw new Error(`invalid ends-at date '${input.endsAt}'`);
        endsAt = normalized;
      }
      if (startsAt && endsAt && Date.parse(startsAt) > Date.parse(endsAt)) {
        throw new Error('starts-at must not be later than ends-at');
      }
      const code = input.code ? input.code.trim() : generateOrgCode(org.slug);
      if (!CODE_RE.test(code)) {
        throw new Error(`invalid signup code '${code}' (4..64 alphanumeric/hyphen/underscore chars)`);
      }
      const existing = db.query('SELECT code FROM org_signup_codes WHERE code = ?').get(code) as { code: string } | null;
      if (existing) throw new Error(`signup code '${code}' already exists`);

      const at = nowIso();
      db.query(
        `INSERT INTO org_signup_codes (code, org_id, starts_at, ends_at, max_uses, uses_count, revoked_at, created_at, created_by)
         VALUES (?, ?, ?, ?, ?, 0, NULL, ?, ?)`,
      ).run(code, org.id, startsAt, endsAt, maxUses, at, input.actorEmailSha256);
      appendEvent(org.id, 'org.code.issued', { code, maxUses, startsAt, endsAt }, input.actorEmailSha256, at);
      return {
        org,
        code: {
          code,
          orgId: org.id,
          startsAt,
          endsAt,
          maxUses,
          usesCount: 0,
          revokedAt: null,
          createdAt: at,
          createdBy: input.actorEmailSha256,
        },
      };
    },

    listSignupCodes(orgRef) {
      const org = findOrg(orgRef);
      if (!org) throw new Error(`org not found: ${orgRef}`);
      const rows = db
        .query(
          `SELECT code, org_id, starts_at, ends_at, max_uses, uses_count, revoked_at, created_at, created_by
           FROM org_signup_codes WHERE org_id = ? ORDER BY created_at ASC, code ASC`,
        )
        .all(org.id) as Array<{
          code: string;
          org_id: string;
          starts_at: string | null;
          ends_at: string | null;
          max_uses: number | null;
          uses_count: number;
          revoked_at: string | null;
          created_at: string;
          created_by: string;
        }>;
      return rows.map(r => ({
        code: r.code,
        orgId: r.org_id,
        startsAt: r.starts_at,
        endsAt: r.ends_at,
        maxUses: r.max_uses,
        usesCount: Number(r.uses_count ?? 0),
        revokedAt: r.revoked_at,
        createdAt: r.created_at,
        createdBy: r.created_by,
      }));
    },

    listMembers(orgRef) {
      const org = findOrg(orgRef);
      if (!org) throw new Error(`org not found: ${orgRef}`);
      const hasMembersTable = hasTable('members');
      const sql = hasMembersTable
        ? `SELECT om.org_id, om.member_id, om.role, om.via_code, om.joined_at, om.left_at, m.email AS member_email, m.name AS member_name
           FROM org_memberships om
           LEFT JOIN members m ON m.id = om.member_id
           WHERE om.org_id = ?
           ORDER BY om.joined_at ASC, om.member_id ASC`
        : `SELECT org_id, member_id, role, via_code, joined_at, left_at, NULL AS member_email, NULL AS member_name
           FROM org_memberships
           WHERE org_id = ?
           ORDER BY joined_at ASC, member_id ASC`;
      const rows = db.query(sql).all(org.id) as Array<{
        org_id: string;
        member_id: string;
        role: string;
        via_code: string | null;
        joined_at: string;
        left_at: string | null;
        member_email: string | null;
        member_name: string | null;
      }>;
      return rows.map(r => ({
        orgId: r.org_id,
        memberId: r.member_id,
        role: r.role as OrgMemberRole,
        viaCode: r.via_code,
        joinedAt: r.joined_at,
        leftAt: r.left_at,
        memberEmail: r.member_email,
        memberName: r.member_name,
      }));
    },

    addOrgAdmin(input) {
      const org = findOrg(input.orgRef);
      if (!org) throw new Error(`org not found: ${input.orgRef}`);
      const memberId = input.memberId.trim();
      if (!memberId) throw new Error('memberId is required');
      if (hasTable('members')) {
        const exists = db.query('SELECT id FROM members WHERE id = ?').get(memberId) as { id: string } | null;
        if (!exists) throw new Error(`member not found: ${memberId}`);
      }
      const at = nowIso();
      db.query(
        `INSERT INTO org_memberships (org_id, member_id, role, via_code, joined_at, left_at)
         VALUES (?, ?, 'org-admin', NULL, ?, NULL)
         ON CONFLICT(org_id, member_id) DO UPDATE SET role = 'org-admin', left_at = NULL`,
      ).run(org.id, memberId, at);
      appendEvent(org.id, 'org.admin.added', { memberId, role: 'org-admin' }, input.actorEmailSha256, at);
      const membership = this.listMembers(org.id).find(m => m.memberId === memberId)!;
      return { org, membership };
    },

    setOrgPlan(input) {
      const before = findOrg(input.orgRef);
      if (!before) throw new Error(`org not found: ${input.orgRef}`);
      const plan = input.plan.trim();
      if (!PLAN_RE.test(plan)) throw new Error(`invalid plan name '${input.plan}'`);
      let nextTrialEndsAt = before.trialEndsAt;
      if (input.trialEndsAt !== undefined) {
        if (input.trialEndsAt === null || input.trialEndsAt === '' || input.trialEndsAt === 'none') {
          nextTrialEndsAt = null;
        } else {
          const normalized = normalizeAdminDate(input.trialEndsAt);
          if (!normalized) throw new Error(`invalid trial date '${input.trialEndsAt}'`);
          nextTrialEndsAt = normalized;
        }
      }
      const nextStatus: OrgStatus = input.status ?? before.status;
      if (!['active', 'grace', 'suspended'].includes(nextStatus)) {
        throw new Error(`invalid org status '${String(nextStatus)}'`);
      }
      const at = nowIso();
      ensurePlanCatalogRow(plan);
      db.query('UPDATE orgs SET plan = ?, trial_ends_at = ?, status = ?, updated_at = ? WHERE id = ?').run(
        plan,
        nextTrialEndsAt,
        nextStatus,
        at,
        before.id,
      );
      const after = findOrg(before.id)!;
      const event = appendEvent(
        before.id,
        'org.plan.changed',
        {
          previousPlan: before.plan,
          nextPlan: after.plan,
          previousTrialEndsAt: before.trialEndsAt,
          nextTrialEndsAt: after.trialEndsAt,
          previousStatus: before.status,
          nextStatus: after.status,
        },
        input.actorEmailSha256,
        at,
      );
      return { before, after, event };
    },

    listSignupRequests(status) {
      const hasMembersTable = hasTable('members');
      const baseSelect = hasMembersTable
        ? `SELECT r.id, r.member_id, r.company_name, r.contact_note, r.status, r.created_at, r.updated_at, m.email AS member_email, m.name AS member_name
           FROM org_signup_requests r
           LEFT JOIN members m ON m.id = r.member_id`
        : `SELECT r.id, r.member_id, r.company_name, r.contact_note, r.status, r.created_at, r.updated_at, NULL AS member_email, NULL AS member_name
           FROM org_signup_requests r`;
      const sql = status
        ? `${baseSelect} WHERE r.status = ? ORDER BY r.created_at ASC, r.id ASC`
        : `${baseSelect} ORDER BY r.created_at ASC, r.id ASC`;
      const rows = (status ? db.query(sql).all(status) : db.query(sql).all()) as Array<{
        id: string;
        member_id: string;
        company_name: string;
        contact_note: string | null;
        status: string;
        created_at: string;
        updated_at: string;
        member_email: string | null;
        member_name: string | null;
      }>;
      return rows.map(r => ({
        id: r.id,
        memberId: r.member_id,
        companyName: r.company_name,
        contactNote: r.contact_note,
        status: r.status as OrgSignupRequestStatus,
        createdAt: r.created_at,
        updatedAt: r.updated_at,
        memberEmail: r.member_email,
        memberName: r.member_name,
      }));
    },

    listEvents(orgRef) {
      const org = findOrg(orgRef);
      if (!org) throw new Error(`org not found: ${orgRef}`);
      const rows = db
        .query(
          'SELECT id, org_id, event_type, payload_json, actor_email_sha256, created_at FROM org_events WHERE org_id = ? ORDER BY created_at ASC, rowid ASC',
        )
        .all(org.id) as Array<{
          id: string;
          org_id: string;
          event_type: string;
          payload_json: string;
          actor_email_sha256: string;
          created_at: string;
        }>;
      return rows.map(r => ({
        id: r.id,
        orgId: r.org_id,
        eventType: r.event_type,
        payload: parseSettings(r.payload_json),
        actorEmailSha256: r.actor_email_sha256,
        createdAt: r.created_at,
      }));
    },

    close() {
      db.close();
    },
  };
}
