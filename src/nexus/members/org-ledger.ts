// ENT-ORG-LEDGER (내부 문서 `ENTERPRISE-SPACE` §3b):
// Enterprise space ledger — four tables (orgs, org_memberships, org_signup_codes, org_signup_requests)
// beside the member ledger, unified with ENT-SIGNUP-ORG-STEP (#41394) and `validateCode(..., 'org')`.
import { randomBytes, randomUUID } from 'node:crypto';
import type { Database } from 'bun:sqlite';
import { ensureOrgsSchema } from './org-schema';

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
  readonly settings: { readonly appApprovalRequired: boolean };
  readonly createdBy: string;
  readonly createdAt: string;
}

export interface OrgMembershipRecord {
  readonly orgId: string;
  readonly slug: string;
  readonly displayName: string;
  readonly memberId: string;
  readonly role: OrgMemberRole;
  readonly viaCode: string | null;
  readonly joinedAt: string;
  readonly leftAt: string | null;
}

export interface OrgSignupCodeRecord {
  readonly code: string;
  readonly orgId: string;
  readonly startsAt: string;
  readonly endsAt: string | null;
  readonly maxUses: number | null;
  readonly uses: number;
  readonly revokedAt: string | null;
  readonly createdAt: string;
}

export interface OrgSignupRequestRecord {
  readonly id: string;
  readonly memberId: string;
  readonly companyName: string;
  readonly contactNote: string | null;
  readonly status: OrgSignupRequestStatus;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export type OrgCodeValidation =
  | {
      readonly valid: true;
      readonly kind: 'org';
      readonly referredReward: null;
      readonly orgId: string;
      readonly orgSlug: string;
      readonly orgDisplayName: string;
    }
  | { readonly valid: false; readonly reason: 'invalid' | 'inactive' | 'exhausted' };

export type OrgCodeRedemptionResult =
  | { readonly outcome: 'joined' | 'already-member'; readonly membership: OrgMembershipRecord }
  | { readonly outcome: 'invalid' | 'inactive' | 'exhausted' | 'member-not-found' };

export interface OrgLedgerMethods {
  createOrg(input: {
    readonly slug: string;
    readonly displayName: string;
    readonly plan?: string;
    readonly trialEndsAt?: string | null;
    readonly status?: OrgStatus;
    readonly appApprovalRequired?: boolean;
    readonly createdBy: string;
  }, now?: string): OrgRecord;
  getOrg(idOrSlug: string): OrgRecord | null;
  listOrgs(): OrgRecord[];
  updateOrgPlan(idOrSlug: string, plan: string, trialEndsAt?: string | null): OrgRecord | null;
  updateOrgStatus(idOrSlug: string, status: OrgStatus): OrgRecord | null;
  issueOrgSignupCode(input: {
    readonly orgId: string;
    readonly code?: string;
    readonly startsAt?: string;
    readonly endsAt?: string | null;
    readonly maxUses?: number | null;
  }, now?: string): OrgSignupCodeRecord;
  revokeOrgSignupCode(code: string, now?: string): boolean;
  listOrgSignupCodes(orgId: string): OrgSignupCodeRecord[];
  redeemOrgSignupCode(memberId: string, code: string, now?: string): OrgCodeRedemptionResult;
  listOrgsForMember(memberId: string): OrgMembershipRecord[];
  addOrgMember(input: {
    readonly orgId: string;
    readonly memberId: string;
    readonly role?: OrgMemberRole;
    readonly viaCode?: string;
  }, now?: string): OrgMembershipRecord;
  setOrgMemberRole(orgId: string, memberId: string, role: OrgMemberRole): boolean;
  removeOrgMember(orgId: string, memberId: string, now?: string): boolean;
  listOrgMembers(orgId: string, options?: { readonly includeLeft?: boolean }): OrgMembershipRecord[];
  orgsForMember(memberId: string): Array<OrgRecord & { readonly role: OrgMemberRole; readonly joinedAt: string }>;
  createOrgSignupRequest(input: {
    readonly memberId: string;
    readonly companyName: string;
    readonly contactNote?: string | null;
  }, now?: string): OrgSignupRequestRecord;
  listOrgSignupRequests(status?: OrgSignupRequestStatus): OrgSignupRequestRecord[];
  updateOrgSignupRequestStatus(requestId: string, status: OrgSignupRequestStatus, now?: string): OrgSignupRequestRecord | null;
}

const ORG_SLUG_PATTERN = /^[a-z0-9][a-z0-9-]{1,47}$/;
const ORG_CODE_PATTERN = /^[A-Za-z0-9_-]{3,80}$/;
const ISO_TIMESTAMP_PATTERN = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?(Z|[+-]\d{2}:\d{2})$/; // 출처: member-store.ts ISO 8601 extended timestamp format
const VALID_ORG_STATUSES = new Set<OrgStatus>(['active', 'grace', 'suspended']);
const VALID_ORG_ROLES = new Set<OrgMemberRole>(['member', 'org-admin']);
const VALID_REQUEST_STATUSES = new Set<OrgSignupRequestStatus>(['pending', 'created', 'declined']);

function normalizeOrgSlug(raw: string): string {
  return raw.trim().toLowerCase();
}

function normalizeOrgCode(raw: string): string {
  return raw.trim().toUpperCase();
}

function parseIsoTimestamp(value: string): string | null {
  const match = ISO_TIMESTAMP_PATTERN.exec(value);
  if (!match) return null;
  const [, year, month, day, hour, minute, providedSecond, fraction = ''] = match;
  const second = providedSecond ?? '00';
  const datePrefix = `${year}-${month}-${day}T${hour}:${minute}:${second}`;
  const localDateTime = new Date(`${datePrefix}.${fraction.padEnd('000'.length, '0')}Z`);
  if (!Number.isFinite(localDateTime.getTime()) || !localDateTime.toISOString().startsWith(`${datePrefix}.`)) return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

function generateOrgCode(slug: string): string {
  const prefix = slug.replace(/[^a-z0-9]/g, '').slice(0, 8).toUpperCase() || 'ORG';
  return `${prefix}-${randomBytes(4).toString('hex').toUpperCase()}`;
}

function parseOrgSettings(raw: unknown): { readonly appApprovalRequired: boolean } {
  if (typeof raw !== 'string' || !raw.trim()) return { appApprovalRequired: false };
  try {
    const parsed = JSON.parse(raw) as { appApprovalRequired?: unknown };
    return { appApprovalRequired: parsed?.appApprovalRequired === true };
  } catch {
    return { appApprovalRequired: false };
  }
}

function tableHasColumn(db: Database, table: string, column: string): boolean {
  const rows = db.query(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
  return rows.some((row) => row.name === column);
}

// Legacy market rows used owner/admin; the shared ledger only knows member and org-admin.
const LEDGER_ROLE = "CASE WHEN role = 'member' THEN 'member' ELSE 'org-admin' END";

// All enterprise stores call this before preparing statements against shared tables.
// orgs is normalized first by ensureOrgsSchema (ENT-LEDGER-UNIFY-1), which owns its own
// transaction and foreign-key toggle and therefore cannot nest inside the one below.
export function migrateOrgLedger(db: Database): void {
  ensureOrgsSchema(db);
  db.exec('PRAGMA legacy_alter_table = ON');
  const foreignKeys = db.query('PRAGMA foreign_keys').get() as { foreign_keys: number };
  const restoreForeignKeys = foreignKeys.foreign_keys === 1 && !db.inTransaction;
  if (restoreForeignKeys) db.exec('PRAGMA foreign_keys = OFF');
  try {
    db.transaction(() => {
      const workshopCodes = tableHasColumn(db, 'org_signup_codes', 'uses');
      const marketMemberships = tableHasColumn(db, 'org_memberships', 'id');
      const bucketMemberships = tableHasColumn(db, 'org_memberships', 'status');
      const legacyBucketTable = tableHasColumn(db, 'org_bucket_memberships', 'status');
      const workshopItems = tableHasColumn(db, 'org_market_items', 'item_id');

      if (workshopCodes) db.exec('ALTER TABLE org_signup_codes RENAME TO legacy_workshop_codes');
      if (marketMemberships || bucketMemberships) db.exec('ALTER TABLE org_memberships RENAME TO legacy_enterprise_memberships');
      if (workshopItems) db.exec('ALTER TABLE org_market_items RENAME TO org_workshop_seed_plugins');
      createOrgLedgerSchema(db);
      // Workshop provisioning used to keep its bucket quota on the orgs row.
      db.exec(`
        INSERT OR IGNORE INTO org_bucket_quotas (org_id, max_bytes, max_files, max_file_bytes, updated_at)
        SELECT id, quota_bytes, quota_bytes, quota_bytes, created_at FROM orgs WHERE quota_bytes IS NOT NULL
      `);
      if (workshopCodes) db.exec(`
        INSERT INTO org_signup_codes (code, org_id, starts_at, max_uses, uses_count, revoked_at, created_at)
        SELECT code, org_id, '', max_uses, uses, CASE WHEN revoked <> 0 THEN created_at END, created_at FROM legacy_workshop_codes;
        DROP TABLE legacy_workshop_codes
      `);
      if (marketMemberships) db.exec(`
        INSERT INTO org_memberships (org_id, member_id, role, joined_at, left_at)
        SELECT org_id, member_id, ${LEDGER_ROLE}, joined_at, left_at FROM (
          SELECT *, ROW_NUMBER() OVER (PARTITION BY org_id, member_id
            ORDER BY left_at IS NULL DESC, joined_at DESC, id DESC) AS rank FROM legacy_enterprise_memberships
        ) WHERE rank = 1
      `);
      if (bucketMemberships) db.exec(`
        INSERT INTO org_memberships (org_id, member_id, role, joined_at, left_at, bucket_grace)
        SELECT org_id, member_id, ${LEDGER_ROLE}, updated_at, CASE WHEN status = 'revoked' THEN updated_at END,
          status = 'grace' FROM legacy_enterprise_memberships
      `);
      if (marketMemberships || bucketMemberships) db.exec('DROP TABLE legacy_enterprise_memberships');
      // A bucket-only table split off by an earlier draft (ENT-LEDGER-UNIFY-4) folds into the ledger too.
      if (legacyBucketTable) db.exec(`
        INSERT OR IGNORE INTO org_memberships (org_id, member_id, role, joined_at, left_at, bucket_grace)
        SELECT org_id, member_id, ${LEDGER_ROLE}, updated_at, CASE WHEN status = 'revoked' THEN updated_at END,
          status = 'grace' FROM org_bucket_memberships;
        DROP TABLE org_bucket_memberships
      `);
    }).immediate();
  } finally {
    db.exec('PRAGMA legacy_alter_table = OFF');
    if (restoreForeignKeys) db.exec('PRAGMA foreign_keys = ON');
  }
}

function createOrgLedgerSchema(db: Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS org_signup_codes (
      code TEXT PRIMARY KEY COLLATE NOCASE,
      org_id TEXT NOT NULL REFERENCES orgs(id),
      starts_at TEXT,
      ends_at TEXT,
      max_uses INTEGER CHECK(max_uses IS NULL OR max_uses > 0),
      revoked_at TEXT,
      created_at TEXT NOT NULL DEFAULT '',
      created_by TEXT NOT NULL DEFAULT '',
      uses_count INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS org_signup_codes_org ON org_signup_codes(org_id, revoked_at);
    CREATE TABLE IF NOT EXISTS org_memberships (
      org_id TEXT NOT NULL,
      member_id TEXT NOT NULL,
      role TEXT NOT NULL DEFAULT 'member' CHECK(role IN ('member', 'org-admin')),
      via_code TEXT COLLATE NOCASE,
      joined_at TEXT NOT NULL,
      left_at TEXT,
      bucket_grace INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (org_id, member_id)
    );
    CREATE INDEX IF NOT EXISTS org_memberships_member ON org_memberships(member_id, left_at);
    CREATE INDEX IF NOT EXISTS org_memberships_org ON org_memberships(org_id, left_at);
    CREATE INDEX IF NOT EXISTS org_memberships_via_code ON org_memberships(via_code);
    CREATE TABLE IF NOT EXISTS org_bucket_quotas (
      org_id TEXT PRIMARY KEY,
      max_bytes INTEGER NOT NULL,
      max_files INTEGER NOT NULL,
      max_file_bytes INTEGER NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS org_signup_requests (
      id TEXT PRIMARY KEY,
      member_id TEXT NOT NULL REFERENCES members(id),
      company_name TEXT NOT NULL,
      contact_note TEXT,
      status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending', 'created', 'declined')),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL DEFAULT ''
    );
    CREATE INDEX IF NOT EXISTS org_signup_requests_status ON org_signup_requests(status, created_at);
    CREATE INDEX IF NOT EXISTS org_signup_requests_member ON org_signup_requests(member_id, status);
  `);

  if (!tableHasColumn(db, 'org_memberships', 'bucket_grace')) {
    db.exec('ALTER TABLE org_memberships ADD COLUMN bucket_grace INTEGER NOT NULL DEFAULT 0');
  }
  if (!tableHasColumn(db, 'org_signup_codes', 'created_by')) {
    db.exec("ALTER TABLE org_signup_codes ADD COLUMN created_by TEXT NOT NULL DEFAULT ''");
  }
  if (!tableHasColumn(db, 'org_signup_codes', 'uses_count')) {
    db.exec('ALTER TABLE org_signup_codes ADD COLUMN uses_count INTEGER NOT NULL DEFAULT 0');
  }
  if (!tableHasColumn(db, 'org_signup_codes', 'created_at')) {
    db.exec(`ALTER TABLE org_signup_codes ADD COLUMN created_at TEXT NOT NULL DEFAULT ''`);
  }
  if (!tableHasColumn(db, 'org_signup_requests', 'updated_at')) {
    db.exec(`ALTER TABLE org_signup_requests ADD COLUMN updated_at TEXT NOT NULL DEFAULT ''`);
    db.exec(`UPDATE org_signup_requests SET updated_at = created_at WHERE updated_at = ''`);
  }
}

function toOrgRecord(row: Record<string, unknown>): OrgRecord {
  return {
    id: String(row.id),
    slug: String(row.slug),
    displayName: String(row.display_name),
    plan: String(row.plan),
    trialEndsAt: row.trial_ends_at == null ? null : String(row.trial_ends_at),
    status: String(row.status) as OrgStatus,
    settings: parseOrgSettings(row.settings_json),
    createdBy: String(row.created_by),
    createdAt: String(row.created_at),
  };
}

function toOrgMembershipRecord(row: Record<string, unknown>): OrgMembershipRecord {
  return {
    orgId: String(row.org_id),
    slug: String(row.slug ?? ''),
    displayName: String(row.display_name ?? ''),
    memberId: String(row.member_id),
    role: String(row.role) as OrgMemberRole,
    viaCode: row.via_code == null ? null : String(row.via_code),
    joinedAt: String(row.joined_at),
    leftAt: row.left_at == null ? null : String(row.left_at),
  };
}

function toOrgSignupRequestRecord(row: Record<string, unknown>): OrgSignupRequestRecord {
  const createdAt = String(row.created_at);
  const updatedAt = row.updated_at && String(row.updated_at) ? String(row.updated_at) : createdAt;
  return {
    id: String(row.id),
    memberId: String(row.member_id),
    companyName: String(row.company_name),
    contactNote: row.contact_note == null ? null : String(row.contact_note),
    status: String(row.status) as OrgSignupRequestStatus,
    createdAt,
    updatedAt,
  };
}

export function createOrgLedger(
  db: Database,
  deps: {
    readonly assertOpen: () => void;
    readonly nowIso: () => string;
    readonly activeForAuth: (memberId: string) => boolean;
  },
): OrgLedgerMethods & {
  readonly validateOrgCode: (code: string, at: string) => OrgCodeValidation;
  readonly joinOrgByValidatedCode: (
    memberId: string,
    validated: Extract<OrgCodeValidation, { readonly valid: true }>,
    viaCode: string,
    at: string,
  ) => { readonly outcome: 'joined' | 'already-member'; readonly membership: OrgMembershipRecord };
} {
  const { assertOpen, nowIso, activeForAuth } = deps;

  const findOrgRow = (idOrSlug: string): Record<string, unknown> | null => {
    const key = idOrSlug.trim();
    if (!key) return null;
    return db.query('SELECT * FROM orgs WHERE id = ? OR slug = ? COLLATE NOCASE').get(key, key) as Record<string, unknown> | null;
  };

  const countCodeUses = (code: string): number => {
    const row = db.query('SELECT uses_count + (SELECT COUNT(*) FROM org_memberships WHERE via_code = c.code COLLATE NOCASE) AS count FROM org_signup_codes c WHERE c.code = ? COLLATE NOCASE')
      .get(code) as { count: number };
    return Number(row?.count ?? 0);
  };

  const validateOrgCode = (code: string, at: string): OrgCodeValidation => {
    assertOpen();
    const atIso = parseIsoTimestamp(at) ?? at;
    const normalized = normalizeOrgCode(code);
    if (!normalized || normalized.length > 80) return { valid: false, reason: 'invalid' };
    const row = db.query(`
      SELECT c.code, c.org_id, c.starts_at, c.ends_at, c.max_uses, c.revoked_at,
             o.slug, o.display_name, o.status
      FROM org_signup_codes c
      JOIN orgs o ON o.id = c.org_id
      WHERE c.code = ? COLLATE NOCASE
    `).get(normalized) as {
      code: string;
      org_id: string;
      starts_at: string | null;
      ends_at: string | null;
      max_uses: number | null;
      revoked_at: string | null;
      slug: string;
      display_name: string;
      status: OrgStatus;
    } | null;
    if (!row) return { valid: false, reason: 'invalid' };
    if (row.revoked_at !== null || row.status !== 'active') return { valid: false, reason: 'inactive' };
    const startsIso = row.starts_at === null ? '' : (parseIsoTimestamp(row.starts_at) ?? row.starts_at);
    const endsIso = row.ends_at === null ? null : (parseIsoTimestamp(row.ends_at) ?? row.ends_at);
    if (atIso < startsIso || (endsIso !== null && atIso >= endsIso)) return { valid: false, reason: 'inactive' };
    if (row.max_uses !== null && countCodeUses(row.code) >= Number(row.max_uses)) {
      return { valid: false, reason: 'exhausted' };
    }
    return {
      valid: true,
      kind: 'org',
      referredReward: null,
      orgId: row.org_id,
      orgSlug: row.slug,
      orgDisplayName: row.display_name,
    };
  };

  const joinOrgByValidatedCode = (
    memberId: string,
    validated: Extract<OrgCodeValidation, { readonly valid: true }>,
    viaCode: string,
    at: string,
  ): { readonly outcome: 'joined' | 'already-member'; readonly membership: OrgMembershipRecord } => {
    const existing = db.query(`SELECT org_id, member_id, role, via_code, joined_at, left_at
      FROM org_memberships WHERE org_id = ? AND member_id = ?`).get(validated.orgId, memberId) as {
      org_id: string; member_id: string; role: OrgMemberRole; via_code: string | null; joined_at: string; left_at: string | null;
    } | null;
    if (existing && existing.left_at === null) {
      return {
        outcome: 'already-member',
        membership: {
          orgId: existing.org_id,
          slug: validated.orgSlug,
          displayName: validated.orgDisplayName,
          memberId: existing.member_id,
          role: existing.role,
          viaCode: existing.via_code,
          joinedAt: existing.joined_at,
          leftAt: null,
        },
      };
    }
    const normalizedCode = normalizeOrgCode(viaCode);
    if (existing) {
      db.query(`UPDATE org_memberships SET role = 'member', via_code = ?, joined_at = ?, left_at = NULL, bucket_grace = 0
        WHERE org_id = ? AND member_id = ?`).run(normalizedCode, at, validated.orgId, memberId);
    } else {
      db.query(`INSERT INTO org_memberships (org_id, member_id, role, via_code, joined_at, left_at)
        VALUES (?, ?, 'member', ?, ?, NULL)`).run(validated.orgId, memberId, normalizedCode, at);
    }
    return {
      outcome: 'joined',
      membership: {
        orgId: validated.orgId,
        slug: validated.orgSlug,
        displayName: validated.orgDisplayName,
        memberId,
        role: 'member',
        viaCode: normalizedCode,
        joinedAt: at,
        leftAt: null,
      },
    };
  };

  return {
    validateOrgCode,
    joinOrgByValidatedCode,

    createOrg(input, at = nowIso()): OrgRecord {
      assertOpen();
      const slug = normalizeOrgSlug(input.slug);
      const displayName = input.displayName.trim();
      const plan = input.plan?.trim() || 'enterprise-trial';
      const createdBy = input.createdBy.trim() || 'admin';
      const status = input.status ?? 'active';
      const settings = { appApprovalRequired: input.appApprovalRequired === true };
      if (!ORG_SLUG_PATTERN.test(slug)) throw new Error('invalid org slug');
      if (!displayName || displayName.length > 120) throw new Error('invalid org displayName');
      if (!plan) throw new Error('invalid org plan');
      if (!VALID_ORG_STATUSES.has(status)) throw new Error('invalid org status');
      const trialEndsAt = input.trialEndsAt == null ? null : parseIsoTimestamp(input.trialEndsAt);
      if (input.trialEndsAt != null && !trialEndsAt) throw new Error('invalid trialEndsAt timestamp');
      const id = `org_${randomBytes(12).toString('hex')}`;
      db.query(`
        INSERT INTO orgs (id, slug, display_name, plan, trial_ends_at, status, settings_json, created_by, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(id, slug, displayName, plan, trialEndsAt, status, JSON.stringify(settings), createdBy, at, at);
      return toOrgRecord(db.query('SELECT * FROM orgs WHERE id = ?').get(id) as Record<string, unknown>);
    },

    getOrg(idOrSlug: string): OrgRecord | null {
      assertOpen();
      const row = findOrgRow(idOrSlug);
      return row ? toOrgRecord(row) : null;
    },

    listOrgs(): OrgRecord[] {
      assertOpen();
      return (db.query('SELECT * FROM orgs ORDER BY created_at, slug').all() as Record<string, unknown>[]).map(toOrgRecord);
    },

    updateOrgPlan(idOrSlug: string, plan: string, trialEndsAt?: string | null): OrgRecord | null {
      assertOpen();
      const row = findOrgRow(idOrSlug);
      if (!row) return null;
      const trimmedPlan = plan.trim();
      if (!trimmedPlan) throw new Error('invalid org plan');
      let nextTrialEndsAt: string | null = row.trial_ends_at == null ? null : String(row.trial_ends_at);
      if (trialEndsAt !== undefined) {
        if (trialEndsAt === null) nextTrialEndsAt = null;
        else {
          const parsed = parseIsoTimestamp(trialEndsAt);
          if (!parsed) throw new Error('invalid trialEndsAt timestamp');
          nextTrialEndsAt = parsed;
        }
      }
      db.query('UPDATE orgs SET plan = ?, trial_ends_at = ?, updated_at = ? WHERE id = ?').run(trimmedPlan, nextTrialEndsAt, nowIso(), String(row.id));
      return toOrgRecord(db.query('SELECT * FROM orgs WHERE id = ?').get(String(row.id)) as Record<string, unknown>);
    },

    updateOrgStatus(idOrSlug: string, status: OrgStatus): OrgRecord | null {
      assertOpen();
      if (!VALID_ORG_STATUSES.has(status)) throw new Error('invalid org status');
      const row = findOrgRow(idOrSlug);
      if (!row) return null;
      db.query('UPDATE orgs SET status = ?, updated_at = ? WHERE id = ?').run(status, nowIso(), String(row.id));
      return toOrgRecord(db.query('SELECT * FROM orgs WHERE id = ?').get(String(row.id)) as Record<string, unknown>);
    },

    issueOrgSignupCode(input, at = nowIso()): OrgSignupCodeRecord {
      assertOpen();
      const org = findOrgRow(input.orgId);
      if (!org) throw new Error('org not found');
      const orgId = String(org.id);
      const startsAt = input.startsAt === undefined ? new Date(0).toISOString() : parseIsoTimestamp(input.startsAt);
      if (!startsAt) throw new Error('invalid org code startsAt');
      const endsAt = input.endsAt == null ? null : parseIsoTimestamp(input.endsAt);
      if (input.endsAt != null && !endsAt) throw new Error('invalid org code endsAt');
      if (endsAt !== null && startsAt >= endsAt) throw new Error('org code startsAt must precede endsAt');
      const maxUses = input.maxUses == null ? null : input.maxUses;
      if (maxUses !== null && (!Number.isSafeInteger(maxUses) || maxUses < 1)) {
        throw new Error('invalid org code maxUses');
      }
      const code = input.code !== undefined ? normalizeOrgCode(input.code) : generateOrgCode(String(org.slug));
      if (!ORG_CODE_PATTERN.test(code)) throw new Error('invalid org signup code');
      db.query(`
        INSERT INTO org_signup_codes (code, org_id, starts_at, ends_at, max_uses, revoked_at, created_at, created_by)
        VALUES (?, ?, ?, ?, ?, NULL, ?, '')
      `).run(code, orgId, startsAt, endsAt, maxUses, at);
      return { code, orgId, startsAt, endsAt, maxUses, uses: 0, revokedAt: null, createdAt: at };
    },

    revokeOrgSignupCode(code: string, at = nowIso()): boolean {
      assertOpen();
      const normalized = normalizeOrgCode(code);
      if (!normalized) return false;
      const result = db.query('UPDATE org_signup_codes SET revoked_at = ? WHERE code = ? COLLATE NOCASE AND revoked_at IS NULL')
        .run(at, normalized);
      return Number(result.changes) > 0;
    },

    listOrgSignupCodes(orgId: string): OrgSignupCodeRecord[] {
      assertOpen();
      const org = findOrgRow(orgId);
      if (!org) return [];
      const rows = db.query('SELECT * FROM org_signup_codes WHERE org_id = ? ORDER BY starts_at, code')
        .all(String(org.id)) as Array<Record<string, unknown>>;
      return rows.map((row) => ({
        code: String(row.code),
        orgId: String(row.org_id),
        startsAt: String(row.starts_at ?? ''),
        endsAt: row.ends_at == null ? null : String(row.ends_at),
        maxUses: row.max_uses == null ? null : Number(row.max_uses),
        uses: countCodeUses(String(row.code)),
        revokedAt: row.revoked_at == null ? null : String(row.revoked_at),
        createdAt: String(row.created_at ?? ''),
      }));
    },

    redeemOrgSignupCode(memberId: string, code: string, at = nowIso()): OrgCodeRedemptionResult {
      assertOpen();
      db.exec('BEGIN IMMEDIATE');
      try {
        if (!activeForAuth(memberId)) { db.exec('COMMIT'); return { outcome: 'member-not-found' }; }
        const validated = validateOrgCode(code, at);
        if (!validated.valid) { db.exec('COMMIT'); return { outcome: validated.reason }; }
        const joined = joinOrgByValidatedCode(memberId, validated, code, at);
        db.exec('COMMIT');
        return joined;
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    },

    listOrgsForMember(memberId: string): OrgMembershipRecord[] {
      assertOpen();
      const rows = db.query(`SELECT m.org_id, o.slug, o.display_name, m.member_id, m.role, m.via_code, m.joined_at, m.left_at
        FROM org_memberships m JOIN orgs o ON o.id = m.org_id
        WHERE m.member_id = ? AND m.left_at IS NULL
        ORDER BY m.joined_at ASC`).all(memberId) as Record<string, unknown>[];
      return rows.map(toOrgMembershipRecord);
    },

    addOrgMember(input, at = nowIso()): OrgMembershipRecord {
      assertOpen();
      const role = input.role ?? 'member';
      if (!VALID_ORG_ROLES.has(role)) throw new Error('invalid org member role');
      db.exec('BEGIN IMMEDIATE');
      try {
        const org = findOrgRow(input.orgId);
        if (!org) throw new Error('org not found');
        const orgId = String(org.id);
        if (!activeForAuth(input.memberId)) throw new Error('member is not active');
        let viaCode: string | null = null;
        if (input.viaCode !== undefined) {
          const check = validateOrgCode(input.viaCode, at);
          if (!check.valid) throw new Error(`org code ${check.reason}`);
          if (check.orgId !== orgId) throw new Error('org code belongs to a different org');
          viaCode = normalizeOrgCode(input.viaCode);
        }
        const existing = db.query(`SELECT m.*, o.slug, o.display_name FROM org_memberships m JOIN orgs o ON o.id = m.org_id WHERE m.org_id = ? AND m.member_id = ?`)
          .get(orgId, input.memberId) as Record<string, unknown> | null;
        if (existing) {
          if (existing.left_at == null) {
            db.exec('COMMIT');
            return toOrgMembershipRecord(existing);
          }
          db.query(`
            UPDATE org_memberships
            SET role = ?, via_code = COALESCE(?, via_code), joined_at = ?, left_at = NULL, bucket_grace = 0
            WHERE org_id = ? AND member_id = ?
          `).run(role, viaCode, at, orgId, input.memberId);
        } else {
          db.query(`
            INSERT INTO org_memberships (org_id, member_id, role, via_code, joined_at, left_at)
            VALUES (?, ?, ?, ?, ?, NULL)
          `).run(orgId, input.memberId, role, viaCode, at);
        }
        const saved = db.query(`SELECT m.*, o.slug, o.display_name FROM org_memberships m JOIN orgs o ON o.id = m.org_id WHERE m.org_id = ? AND m.member_id = ?`)
          .get(orgId, input.memberId) as Record<string, unknown>;
        db.exec('COMMIT');
        return toOrgMembershipRecord(saved);
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    },

    setOrgMemberRole(orgId: string, memberId: string, role: OrgMemberRole): boolean {
      assertOpen();
      if (!VALID_ORG_ROLES.has(role)) throw new Error('invalid org member role');
      const org = findOrgRow(orgId);
      if (!org) return false;
      const res = db.query('UPDATE org_memberships SET role = ? WHERE org_id = ? AND member_id = ? AND left_at IS NULL')
        .run(role, String(org.id), memberId);
      return Number(res.changes) > 0;
    },

    removeOrgMember(orgId: string, memberId: string, at = nowIso()): boolean {
      assertOpen();
      const org = findOrgRow(orgId);
      if (!org) return false;
      const res = db.query('UPDATE org_memberships SET left_at = ? WHERE org_id = ? AND member_id = ? AND left_at IS NULL')
        .run(at, String(org.id), memberId);
      return Number(res.changes) > 0;
    },

    listOrgMembers(orgId: string, options?: { readonly includeLeft?: boolean }): OrgMembershipRecord[] {
      assertOpen();
      const org = findOrgRow(orgId);
      if (!org) return [];
      const sql = options?.includeLeft
        ? 'SELECT m.*, o.slug, o.display_name FROM org_memberships m JOIN orgs o ON o.id = m.org_id WHERE m.org_id = ? ORDER BY m.joined_at, m.member_id'
        : 'SELECT m.*, o.slug, o.display_name FROM org_memberships m JOIN orgs o ON o.id = m.org_id WHERE m.org_id = ? AND m.left_at IS NULL ORDER BY m.joined_at, m.member_id';
      return (db.query(sql).all(String(org.id)) as Record<string, unknown>[]).map(toOrgMembershipRecord);
    },

    orgsForMember(memberId: string): Array<OrgRecord & { readonly role: OrgMemberRole; readonly joinedAt: string }> {
      assertOpen();
      const rows = db.query(`
        SELECT o.*, m.role, m.joined_at
        FROM org_memberships m
        JOIN orgs o ON o.id = m.org_id
        WHERE m.member_id = ? AND m.left_at IS NULL
        ORDER BY m.joined_at, o.slug
      `).all(memberId) as Record<string, unknown>[];
      return rows.map((row) => ({
        ...toOrgRecord(row),
        role: String(row.role) as OrgMemberRole,
        joinedAt: String(row.joined_at),
      }));
    },

    createOrgSignupRequest(input, at = nowIso()): OrgSignupRequestRecord {
      assertOpen();
      const companyName = input.companyName.trim();
      if (!companyName || companyName.length > 160) throw new Error('invalid companyName');
      if (!activeForAuth(input.memberId)) throw new Error('member is not active');
      const contactNote = input.contactNote == null ? null : input.contactNote.trim() || null;
      const id = `orgreq_${randomUUID()}`;
      db.query(`
        INSERT INTO org_signup_requests (id, member_id, company_name, contact_note, status, created_at, updated_at)
        VALUES (?, ?, ?, ?, 'pending', ?, ?)
      `).run(id, input.memberId, companyName, contactNote, at, at);
      return toOrgSignupRequestRecord(
        db.query('SELECT * FROM org_signup_requests WHERE id = ?').get(id) as Record<string, unknown>,
      );
    },

    listOrgSignupRequests(status?: OrgSignupRequestStatus): OrgSignupRequestRecord[] {
      assertOpen();
      if (status !== undefined && !VALID_REQUEST_STATUSES.has(status)) throw new Error('invalid org signup request status');
      const rows = status !== undefined
        ? (db.query('SELECT * FROM org_signup_requests WHERE status = ? ORDER BY created_at DESC, id').all(status) as Record<string, unknown>[])
        : (db.query('SELECT * FROM org_signup_requests ORDER BY created_at DESC, id').all() as Record<string, unknown>[]);
      return rows.map(toOrgSignupRequestRecord);
    },

    updateOrgSignupRequestStatus(requestId: string, status: OrgSignupRequestStatus, at = nowIso()): OrgSignupRequestRecord | null {
      assertOpen();
      if (!VALID_REQUEST_STATUSES.has(status)) throw new Error('invalid org signup request status');
      const res = db.query('UPDATE org_signup_requests SET status = ?, updated_at = ? WHERE id = ?')
        .run(status, at, requestId);
      if (Number(res.changes) === 0) return null;
      return toOrgSignupRequestRecord(
        db.query('SELECT * FROM org_signup_requests WHERE id = ?').get(requestId) as Record<string, unknown>,
      );
    },
  };
}
