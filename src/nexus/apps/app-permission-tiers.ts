// APP-PERMISSION-TIERS (0.4.4 P1): app.yaml permission tier contract (basic / app-scoped / full-access),
// version-bound consent evaluation (re-consent on version, tier, or scope change), and fail-closed market
// verification badge gate for full-access apps.
import { Database } from 'bun:sqlite';
import { createHash } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { isRecord } from '../../primitives/guards.js';
import type { AppContractIssue, AppManifest } from './app-contract.js';

export const APP_PERMISSION_TIERS = ['basic', 'app-scoped', 'full-access'] as const;
export type AppPermissionTier = (typeof APP_PERMISSION_TIERS)[number];

export const MARKET_VERIFICATION_BADGES = ['none', 'unverified', 'verified', 'revoked'] as const;
export type MarketVerificationBadge = (typeof MARKET_VERIFICATION_BADGES)[number];

/** Closed vocabulary of scoped capabilities an `app-scoped` app may request in `app.yaml`. */
export const APP_SCOPED_CAPABILITIES = [
  'notifications',
  'clipboard',
  'files:app',
  'camera',
  'microphone',
  'network:external',
  'calendar:read',
  'calendar:write',
  'contacts:read',
  'location',
] as const;
export type AppScopedCapability = (typeof APP_SCOPED_CAPABILITIES)[number];

export interface AppPermissionDeclaration {
  readonly tier: AppPermissionTier;
  readonly scopes?: readonly string[];
  readonly reason?: string;
}

export interface NormalizedAppPermissions {
  readonly tier: AppPermissionTier;
  readonly scopes: readonly string[];
  readonly reason: string | null;
  readonly scopesDigest: string;
}

export interface AppPermissionConsentRecord {
  readonly memberId: string;
  readonly appSlug: string;
  readonly appVersion: string;
  readonly tier: AppPermissionTier;
  readonly scopes: readonly string[];
  readonly scopesDigest: string;
  readonly marketBadge: MarketVerificationBadge;
  readonly grantedAt: string;
  readonly revokedAt: string | null;
}

export interface AppPermissionAuditRow {
  readonly id: number;
  readonly memberId: string;
  readonly appSlug: string;
  readonly appVersion: string;
  readonly tier: AppPermissionTier;
  readonly scopesDigest: string;
  readonly marketBadge: MarketVerificationBadge;
  readonly action: 'grant' | 'reconsent' | 'revoke';
  readonly reason: string | null;
  readonly at: string;
}

export type AppPermissionBlockCode =
  | 'market-badge-required'
  | 'consent-required'
  | 'version-changed'
  | 'tier-changed'
  | 'scopes-changed'
  | 'consent-revoked';

export type AppPermissionDecision =
  | {
      readonly allowed: true;
      readonly tier: AppPermissionTier;
      readonly scopes: readonly string[];
      readonly reason: 'basic-default' | 'consent-valid';
      readonly consentRequired: false;
      readonly blockedByBadge: false;
    }
  | {
      readonly allowed: false;
      readonly tier: AppPermissionTier;
      readonly scopes: readonly string[];
      readonly code: AppPermissionBlockCode;
      readonly reason: string;
      readonly consentRequired: boolean;
      readonly blockedByBadge: boolean;
    };

export class AppPermissionError extends Error {
  constructor(
    readonly code: AppPermissionBlockCode | 'invalid-input',
    message: string,
  ) {
    super(message);
    this.name = 'AppPermissionError';
  }
}

const permissionKeys = new Set(['tier', 'scopes', 'reason']);
const tierSet = new Set<string>(APP_PERMISSION_TIERS);
const scopedCapabilitySet = new Set<string>(APP_SCOPED_CAPABILITIES);
const slugPattern = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/u;
const versionPattern = /^[A-Za-z0-9][A-Za-z0-9._+-]{0,63}$/u;
const memberIdPattern = /^[A-Za-z0-9._:@-]{1,128}$/u;

export function isValidAppVersion(value: unknown): value is string {
  return typeof value === 'string' && versionPattern.test(value);
}

/** Deterministic SHA-256 digest of a canonicalized sorted scope list. */
export function permissionScopesDigest(scopes: readonly string[]): string {
  const canonical = [...new Set(scopes)].sort();
  return createHash('sha256').update(JSON.stringify(canonical)).digest('hex');
}

/** Validate `permissions` block in `app.yaml` without leaking raw source values in diagnostics. */
export function validateAppPermissions(raw: unknown): AppContractIssue[] {
  if (raw === undefined) return [];
  const errors: AppContractIssue[] = [];
  if (!isRecord(raw)) {
    errors.push({ path: '/permissions', reason: 'permissions 는 맵이어야 한다' });
    return errors;
  }
  let unknownIndex = 0;
  for (const key of Object.keys(raw)) {
    if (!permissionKeys.has(key)) {
      errors.push({ path: `/permissions/@unknown:${unknownIndex++}`, reason: 'permissions 에 허용되지 않은 키가 있다' });
    }
  }
  const tier = raw.tier;
  if (typeof tier !== 'string' || !tierSet.has(tier)) {
    errors.push({ path: '/permissions/tier', reason: 'permissions.tier 는 basic, app-scoped, full-access 중 하나여야 한다' });
    return errors;
  }
  const scopes = raw.scopes;
  if (scopes !== undefined) {
    if (!Array.isArray(scopes)) {
      errors.push({ path: '/permissions/scopes', reason: 'permissions.scopes 는 문자열 목록이어야 한다' });
    } else {
      const seen = new Set<string>();
      scopes.forEach((entry, index) => {
        if (typeof entry !== 'string' || !scopedCapabilitySet.has(entry)) {
          errors.push({ path: `/permissions/scopes/${index}`, reason: '허용된 앱 권한 범위가 아니다' });
          return;
        }
        if (seen.has(entry)) {
          errors.push({ path: `/permissions/scopes/${index}`, reason: '중복된 앱 권한 범위다' });
        }
        seen.add(entry);
      });
    }
  }
  if (tier === 'basic' && Array.isArray(scopes) && scopes.length > 0) {
    errors.push({ path: '/permissions/scopes', reason: 'basic 권한 단계에서는 추가 scopes 를 선언할 수 없다' });
  }
  if (tier === 'app-scoped' && (!Array.isArray(scopes) || scopes.length === 0)) {
    errors.push({ path: '/permissions/scopes', reason: 'app-scoped 권한 단계는 하나 이상의 scopes 선언이 필요하다' });
  }
  if (raw.reason !== undefined && (typeof raw.reason !== 'string' || raw.reason.trim().length === 0)) {
    errors.push({ path: '/permissions/reason', reason: 'permissions.reason 은 비어 있지 않은 문자열이어야 한다' });
  }
  if (tier === 'full-access' && (typeof raw.reason !== 'string' || raw.reason.trim().length === 0)) {
    errors.push({ path: '/permissions/reason', reason: 'full-access 권한 단계는 사유(reason) 선언이 필수다' });
  }
  return errors;
}

/** Normalize an `AppManifest`'s declared permission tier (omitted -> `basic` default). */
export function resolveAppPermissions(manifest: Pick<AppManifest, 'permissions'>): NormalizedAppPermissions {
  const decl = manifest.permissions;
  if (!decl) {
    return { tier: 'basic', scopes: [], reason: null, scopesDigest: permissionScopesDigest([]) };
  }
  const issues = validateAppPermissions(decl);
  if (issues.length > 0) {
    throw new AppPermissionError('invalid-input', `invalid app permissions: ${issues[0]!.path}`);
  }
  const scopes = [...new Set(decl.scopes ?? [])].sort();
  return {
    tier: decl.tier,
    scopes,
    reason: decl.reason ? decl.reason.trim() : null,
    scopesDigest: permissionScopesDigest(scopes),
  };
}

export interface EvaluateAppPermissionInput {
  readonly manifest: Pick<AppManifest, 'slug' | 'version' | 'permissions'>;
  readonly appVersion?: string;
  readonly marketBadge?: MarketVerificationBadge | null;
  readonly consent?: AppPermissionConsentRecord | null;
}

/** Pure policy evaluation: basic allowed immediately; full-access requires verified market badge; non-basic requires
 *  active consent bound to exact (appVersion, tier, scopesDigest). */
export function evaluateAppPermissionAccess(input: EvaluateAppPermissionInput): AppPermissionDecision {
  const perms = resolveAppPermissions(input.manifest);
  const appVersion = input.appVersion ?? input.manifest.version;
  const badge: MarketVerificationBadge = input.marketBadge ?? 'none';

  if (perms.tier === 'basic') {
    return {
      allowed: true,
      tier: perms.tier,
      scopes: perms.scopes,
      reason: 'basic-default',
      consentRequired: false,
      blockedByBadge: false,
    };
  }

  if (perms.tier === 'full-access' && badge !== 'verified') {
    return {
      allowed: false,
      tier: perms.tier,
      scopes: perms.scopes,
      code: 'market-badge-required',
      reason: `full-access 권한은 마켓 검증 배지(verified)가 있는 앱에만 허용된다 (현재: ${badge})`,
      consentRequired: false,
      blockedByBadge: true,
    };
  }

  if (!isValidAppVersion(appVersion)) {
    throw new AppPermissionError('invalid-input', 'non-basic app permission check requires a valid appVersion');
  }

  const consent = input.consent;
  if (!consent) {
    return {
      allowed: false,
      tier: perms.tier,
      scopes: perms.scopes,
      code: 'consent-required',
      reason: `${perms.tier} 권한 실행을 위해 버전 ${appVersion} 동의가 필요하다`,
      consentRequired: true,
      blockedByBadge: false,
    };
  }

  if (consent.revokedAt !== null) {
    return {
      allowed: false,
      tier: perms.tier,
      scopes: perms.scopes,
      code: 'consent-revoked',
      reason: '철회된 앱 권한 동의 — 다시 동의해야 실행할 수 있다',
      consentRequired: true,
      blockedByBadge: false,
    };
  }

  if (consent.appSlug !== input.manifest.slug) {
    return {
      allowed: false,
      tier: perms.tier,
      scopes: perms.scopes,
      code: 'consent-required',
      reason: '다른 앱의 동의 기록은 적용할 수 없다',
      consentRequired: true,
      blockedByBadge: false,
    };
  }

  if (consent.appVersion !== appVersion) {
    return {
      allowed: false,
      tier: perms.tier,
      scopes: perms.scopes,
      code: 'version-changed',
      reason: `앱 버전이 ${consent.appVersion} → ${appVersion} 으로 바뀌어 재동의가 필요하다`,
      consentRequired: true,
      blockedByBadge: false,
    };
  }

  if (consent.tier !== perms.tier) {
    return {
      allowed: false,
      tier: perms.tier,
      scopes: perms.scopes,
      code: 'tier-changed',
      reason: `권한 단계가 ${consent.tier} → ${perms.tier} 으로 바뀌어 재동의가 필요하다`,
      consentRequired: true,
      blockedByBadge: false,
    };
  }

  if (consent.scopesDigest !== perms.scopesDigest) {
    return {
      allowed: false,
      tier: perms.tier,
      scopes: perms.scopes,
      code: 'scopes-changed',
      reason: '요청 권한 범위가 바뀌어 재동의가 필요하다',
      consentRequired: true,
      blockedByBadge: false,
    };
  }

  return {
    allowed: true,
    tier: perms.tier,
    scopes: perms.scopes,
    reason: 'consent-valid',
    consentRequired: false,
    blockedByBadge: false,
  };
}

export interface GrantPermissionInput {
  readonly memberId: string;
  readonly manifest: Pick<AppManifest, 'slug' | 'version' | 'permissions'>;
  readonly appVersion?: string;
  readonly marketBadge?: MarketVerificationBadge | null;
}

export interface CheckPermissionInput {
  readonly memberId: string;
  readonly manifest: Pick<AppManifest, 'slug' | 'version' | 'permissions'>;
  readonly appVersion?: string;
  readonly marketBadge?: MarketVerificationBadge | null;
}

export interface RevokePermissionInput {
  readonly memberId: string;
  readonly appSlug: string;
  readonly reason?: string;
}

export interface AppPermissionConsentStore {
  grant(input: GrantPermissionInput): AppPermissionConsentRecord;
  check(input: CheckPermissionInput): AppPermissionDecision;
  get(memberId: string, appSlug: string): AppPermissionConsentRecord | null;
  revoke(input: RevokePermissionInput): boolean;
  history(memberId: string, appSlug: string): AppPermissionAuditRow[];
  close(): void;
}

function assertSafeMemberAndSlug(memberId: string, appSlug: string): void {
  if (!memberIdPattern.test(memberId)) throw new AppPermissionError('invalid-input', 'invalid memberId');
  if (!slugPattern.test(appSlug)) throw new AppPermissionError('invalid-input', 'invalid appSlug');
}

/** Durable SQLite store for member app-permission consents and re-consent audit trail. */
export function createAppPermissionConsentStore(
  databasePath: string,
  now: () => number = Date.now,
): AppPermissionConsentStore {
  mkdirSync(dirname(databasePath), { recursive: true, mode: 0o700 });
  const db = new Database(databasePath);
  try {
    db.exec('PRAGMA busy_timeout = 5000');
    db.exec('PRAGMA journal_mode = WAL');
    db.exec(`CREATE TABLE IF NOT EXISTS app_permission_consents (
      member_id TEXT NOT NULL,
      app_slug TEXT NOT NULL,
      app_version TEXT NOT NULL,
      tier TEXT NOT NULL,
      scopes_json TEXT NOT NULL,
      scopes_digest TEXT NOT NULL,
      market_badge TEXT NOT NULL,
      granted_at TEXT NOT NULL,
      revoked_at TEXT,
      PRIMARY KEY (member_id, app_slug)
    )`);
    db.exec(`CREATE TABLE IF NOT EXISTS app_permission_consent_audit (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      member_id TEXT NOT NULL,
      app_slug TEXT NOT NULL,
      app_version TEXT NOT NULL,
      tier TEXT NOT NULL,
      scopes_digest TEXT NOT NULL,
      market_badge TEXT NOT NULL,
      action TEXT NOT NULL,
      reason TEXT,
      at TEXT NOT NULL
    )`);
  } catch (error) {
    db.close();
    throw error;
  }

  const readOne = (memberId: string, appSlug: string): AppPermissionConsentRecord | null => {
    const row = db.query(`SELECT member_id, app_slug, app_version, tier, scopes_json, scopes_digest, market_badge, granted_at, revoked_at
      FROM app_permission_consents WHERE member_id = ? AND app_slug = ?`).get(memberId, appSlug) as {
      member_id: string;
      app_slug: string;
      app_version: string;
      tier: AppPermissionTier;
      scopes_json: string;
      scopes_digest: string;
      market_badge: MarketVerificationBadge;
      granted_at: string;
      revoked_at: string | null;
    } | null;
    if (!row) return null;
    return {
      memberId: row.member_id,
      appSlug: row.app_slug,
      appVersion: row.app_version,
      tier: row.tier,
      scopes: JSON.parse(row.scopes_json) as string[],
      scopesDigest: row.scopes_digest,
      marketBadge: row.market_badge,
      grantedAt: row.granted_at,
      revokedAt: row.revoked_at,
    };
  };

  return {
    grant(input) {
      assertSafeMemberAndSlug(input.memberId, input.manifest.slug);
      const perms = resolveAppPermissions(input.manifest);
      const appVersion = input.appVersion ?? input.manifest.version;
      if (!isValidAppVersion(appVersion)) {
        throw new AppPermissionError('invalid-input', 'grant requires a valid appVersion');
      }
      const badge: MarketVerificationBadge = input.marketBadge ?? 'none';
      if (perms.tier === 'full-access' && badge !== 'verified') {
        throw new AppPermissionError(
          'market-badge-required',
          `full-access 권한은 마켓 검증 배지(verified)가 있는 앱에만 동의할 수 있다 (현재: ${badge})`,
        );
      }
      const at = new Date(now()).toISOString();
      const tx = db.transaction((): AppPermissionConsentRecord => {
        const prior = readOne(input.memberId, input.manifest.slug);
        const action: 'grant' | 'reconsent' = prior ? 'reconsent' : 'grant';
        const reason = prior
          ? (prior.appVersion !== appVersion ? `version ${prior.appVersion} -> ${appVersion}`
            : prior.tier !== perms.tier ? `tier ${prior.tier} -> ${perms.tier}`
            : prior.scopesDigest !== perms.scopesDigest ? 'scopes updated'
            : prior.revokedAt !== null ? 'regranted after revoke' : 'refreshed')
          : null;
        db.query(`INSERT INTO app_permission_consents (
            member_id, app_slug, app_version, tier, scopes_json, scopes_digest, market_badge, granted_at, revoked_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL)
          ON CONFLICT(member_id, app_slug) DO UPDATE SET
            app_version = excluded.app_version,
            tier = excluded.tier,
            scopes_json = excluded.scopes_json,
            scopes_digest = excluded.scopes_digest,
            market_badge = excluded.market_badge,
            granted_at = excluded.granted_at,
            revoked_at = NULL`).run(
          input.memberId,
          input.manifest.slug,
          appVersion,
          perms.tier,
          JSON.stringify(perms.scopes),
          perms.scopesDigest,
          badge,
          at,
        );
        db.query(`INSERT INTO app_permission_consent_audit (
            member_id, app_slug, app_version, tier, scopes_digest, market_badge, action, reason, at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
          input.memberId,
          input.manifest.slug,
          appVersion,
          perms.tier,
          perms.scopesDigest,
          badge,
          action,
          reason,
          at,
        );
        return readOne(input.memberId, input.manifest.slug)!;
      });
      return tx();
    },

    check(input) {
      assertSafeMemberAndSlug(input.memberId, input.manifest.slug);
      const consent = readOne(input.memberId, input.manifest.slug);
      return evaluateAppPermissionAccess({
        manifest: input.manifest,
        ...(input.appVersion !== undefined ? { appVersion: input.appVersion } : {}),
        ...(input.marketBadge !== undefined ? { marketBadge: input.marketBadge } : {}),
        consent,
      });
    },

    get(memberId, appSlug) {
      assertSafeMemberAndSlug(memberId, appSlug);
      return readOne(memberId, appSlug);
    },

    revoke(input) {
      assertSafeMemberAndSlug(input.memberId, input.appSlug);
      const at = new Date(now()).toISOString();
      const tx = db.transaction((): boolean => {
        const prior = readOne(input.memberId, input.appSlug);
        if (!prior || prior.revokedAt !== null) return false;
        db.query('UPDATE app_permission_consents SET revoked_at = ? WHERE member_id = ? AND app_slug = ?')
          .run(at, input.memberId, input.appSlug);
        db.query(`INSERT INTO app_permission_consent_audit (
            member_id, app_slug, app_version, tier, scopes_digest, market_badge, action, reason, at
          ) VALUES (?, ?, ?, ?, ?, ?, 'revoke', ?, ?)`).run(
          input.memberId,
          input.appSlug,
          prior.appVersion,
          prior.tier,
          prior.scopesDigest,
          prior.marketBadge,
          input.reason ?? null,
          at,
        );
        return true;
      });
      return tx();
    },

    history(memberId, appSlug) {
      assertSafeMemberAndSlug(memberId, appSlug);
      const rows = db.query(`SELECT id, member_id, app_slug, app_version, tier, scopes_digest, market_badge, action, reason, at
        FROM app_permission_consent_audit WHERE member_id = ? AND app_slug = ? ORDER BY id ASC`).all(memberId, appSlug) as Array<{
        id: number;
        member_id: string;
        app_slug: string;
        app_version: string;
        tier: AppPermissionTier;
        scopes_digest: string;
        market_badge: MarketVerificationBadge;
        action: 'grant' | 'reconsent' | 'revoke';
        reason: string | null;
        at: string;
      }>;
      return rows.map((row) => ({
        id: row.id,
        memberId: row.member_id,
        appSlug: row.app_slug,
        appVersion: row.app_version,
        tier: row.tier,
        scopesDigest: row.scopes_digest,
        marketBadge: row.market_badge,
        action: row.action,
        reason: row.reason,
        at: row.at,
      }));
    },

    close() {
      db.close();
    },
  };
}
