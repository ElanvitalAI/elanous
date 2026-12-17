import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { LlmKeyError, type LlmKeysClient } from '../../kit/compute-grant/llm-keys.js';
import { endOfDay, usd, type GrantPolicy } from '../../kit/compute-grant/policy.js';
import { Database } from 'bun:sqlite';
import { chmodSync, mkdirSync, readFileSync } from 'node:fs';
import { parse as parseYaml } from 'yaml';
import { dirname, join } from 'node:path';
import { ENTERPRISE_CONSENT_COPY, type EnterpriseTermsMethods } from './enterprise-terms.js';
import { nexusRootDir } from '../paths.js';
import { HANDLE_PATTERN, isReservedHandle, suggestAlternatives } from './member-handle-suggest.js';
import { checkAppSlugName, type AppSlugNameVerdict } from './app-slug-name.js';
import { createAppLifecycleEvent, validateAppLifecycleEvent, type AppLifecycleEvent } from '../apps/app-lifecycle-ledger.js';
import {
  createOrgLedger,
  migrateOrgLedger,
  type OrgCodeRedemptionResult,
  type OrgCodeValidation,
  type OrgLedgerMethods,
  type OrgMemberRole,
  type OrgMembershipRecord,
  type OrgRecord,
  type OrgSignupCodeRecord,
  type OrgSignupRequestRecord,
  type OrgSignupRequestStatus,
  type OrgStatus,
} from './org-ledger.js';

export type {
  OrgCodeRedemptionResult,
  OrgCodeValidation,
  OrgLedgerMethods,
  OrgMemberRole,
  OrgMembershipRecord,
  OrgRecord,
  OrgSignupCodeRecord,
  OrgSignupRequestRecord,
  OrgSignupRequestStatus,
  OrgStatus,
};

const handleChangePolicy = parseYaml(readFileSync(new URL('./member-handle-policy.yaml', import.meta.url), 'utf8')) as { cooldownDays: number };

export interface OrgSignupRequestInput {
  readonly companyName: string;
  readonly contactNote?: string;
}

export interface MemberSignupIntent {
  readonly consents: Readonly<Record<string, string>>;
  readonly newsletterPreference?: MemberNewsletterPreferenceInput;
  /** Public member handle from a referral link; never an authentication credential. */
  readonly referrerMemberId?: string;
  readonly legacyPublicId?: string;
  readonly referralCode?: string;
  readonly eventCode?: string;
  /** Enterprise signup code entered explicitly at signup (joins org_memberships on completion). */
  readonly orgCode?: string;
  /** Enterprise space request when signing up without an org code (creates pending org_signup_requests row). */
  readonly orgSignupRequest?: OrgSignupRequestInput;
  /** OAuth-only native return URI; it is carried inside the encrypted state cookie, never persisted on the member. */
  readonly appRedirectUri?: string;
  /** S256 challenge for the verifier retained by the native app, preventing custom-scheme interception. */
  readonly appCodeChallenge?: string;
}

export interface MemberNewsletterPreferenceInput {
  readonly choice: 'opted_in' | 'declined';
  readonly revision: 'newsletter-v1';
}

export interface MemberNewsletterPreference extends MemberNewsletterPreferenceInput {
  readonly updatedAt: string;
}

export interface MemberAppAuthCode {
  readonly appId: string;
  readonly memberId: string;
}

export interface GoogleMemberIdentity {
  readonly sub: string;
  readonly email: string;
  readonly emailVerified: true;
  readonly name: string;
}

export interface MemberProfile {
  readonly id: string;
  readonly email: string;
  readonly name: string;
  readonly referralCode: string;
  readonly invitedBy: string | null;
  readonly eventCode: string | null;
  readonly createdAt: string;
}

export interface MemberHandleAvailability { readonly status: 'ok' | 'taken' | 'reserved' | 'invalid'; readonly alternatives: string[] }

export interface MemberKeyInfo { readonly id: string; readonly name: string; readonly createdAt: string; readonly lastUsedAt: string | null }
export interface IssuedMemberKey extends MemberKeyInfo { readonly key: string }
export interface MemberRegistration extends MemberProfile {
  readonly initialKey?: IssuedMemberKey;
  readonly orgMembership?: OrgMembershipRecord;
  readonly orgSignupRequest?: OrgSignupRequestRecord;
  readonly session: { readonly token: string; readonly expiresAt: string };
}
export interface MemberKeyMatch { readonly memberId: string; readonly keyId: string }
export interface MemberAccessToken { readonly token: string; readonly memberId: string; readonly scopes: string[]; readonly expiresAt: string }
export interface MemberAccessMatch extends MemberKeyMatch { readonly scopes: string[]; readonly audience: string | null }

export interface MemberPlanEntitlements {
  readonly plan: string;
  readonly entitlements: Readonly<Record<string, unknown>>;
}

export interface MemberAppSlot {
  readonly appId: string;
  readonly appSlug: string;
  readonly memberId: string;
  readonly templateSlug: string;
  readonly createdAt: string;
  readonly lifecycleEvent: AppLifecycleEvent;
}

export type MemberAppSlotCreation =
  | { readonly outcome: 'created' | 'already-exists'; readonly slot: MemberAppSlot }
  | { readonly outcome: 'member-not-found' | 'slug-taken' }
  | { readonly outcome: 'slot-limit-reached'; readonly limit: number }
  | { readonly outcome: 'slug-invalid'; readonly reason: Extract<AppSlugNameVerdict, { ok: false }>['reason'] };

export type MemberAppSlugAvailability =
  | { readonly available: true; readonly slug: string }
  | { readonly available: false; readonly reason: Extract<AppSlugNameVerdict, { ok: false }>['reason'] | 'taken' };

export const MAX_RETIRED_APP_SLUGS = 5;

export type MemberAppSlotRename =
  | { readonly outcome: 'renamed'; readonly slot: MemberAppSlot; readonly previousAppSlug: string }
  | { readonly outcome: 'unchanged'; readonly slot: MemberAppSlot }
  | { readonly outcome: 'member-not-found' | 'app-slot-not-found' | 'slug-taken' | 'rename-limit' }
  | { readonly outcome: 'slug-invalid'; readonly reason: Extract<AppSlugNameVerdict, { ok: false }>['reason'] };

export type MemberCodeValidation =
  | { readonly valid: true; readonly kind: 'referral' | 'event'; readonly referredReward: 'none' | null; readonly benefit?: 'non-monetary'; readonly finalizesAt?: string }
  | Extract<OrgCodeValidation, { readonly valid: true }>
  | { readonly valid: false; readonly reason: 'invalid' | 'inactive' | 'exhausted' };

export interface MemberFileSpaceRecord {
  readonly memberId: string;
  readonly handle: string;
  readonly privatePrefix: string;
  readonly publicPrefix: string;
  readonly bucketIsolation: 'standard' | 'test-isolated';
  readonly status: 'active' | 'revoked';
  readonly revokedReason: 'handle-changed' | 'member-deleted' | null;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly revokedAt: string | null;
}

export type OwnerUnlockOutcome = 'claimed' | 'not-unlockable' | 'not-owner' | 'bad-code' | 'unavailable' | 'claim-failed';

export interface MemberStore extends OrgLedgerMethods, EnterpriseTermsMethods {
  /** Persisted deletion state is authoritative for every new app credential or owner mutation. */
  activeForAuth(memberId: string): boolean;
  /** Serialize a synchronous issuer with DELETE's member-store transaction. */
  withActiveForAuth<T>(memberId: string, effect: () => T): { active: true; value: T } | { active: false };
  activeReferralCodeForMember(memberId: string): string | null;
  referralsForMember(memberId: string): Array<{ inviteeId: string; referralCode: string; eventCode: string | null; invitedAt: string }>;
  rotateReferralCode(memberId: string, now?: string): string;
  revokeReferralCode(memberId: string, now?: string): boolean;
  provisionEventCode(input: {
    readonly code: string;
    readonly maxUses: number;
    readonly benefitKind?: 'non-monetary' | 'api-key-grant';
    readonly startsAt?: string;
    readonly endsAt?: string;
  }): void;
  reconcileEventApiKey(input: { code: string; memberId: string; issuer: Pick<LlmKeysClient, 'list' | 'disable'> }): Promise<
    { ok: true; status: 'released' | 'completed' } | { ok: false; reason: 'invalid' | 'pending' }
  >;
  redeemEventApiKey(input: { code: string; memberId: string; issuer: Pick<LlmKeysClient, 'create' | 'disable'> & Partial<Pick<LlmKeysClient, 'list'>>; policy: GrantPolicy }): Promise<
    | { ok: true; key: string; expiresAt: string }
    | { ok: false; reason: 'invalid' | 'inactive' | 'exhausted' | 'already-redeemed' | 'provider-error' | 'pending' }
  >;
  recordSignupStart(networkKey: string, at: string, windowStartsAt: string, limit: number): boolean;
  consumeOAuthState(state: string, expiresAt: string, now?: string): boolean;
  createAppAuthCode?(input: { readonly code: string; readonly state: string; readonly codeChallenge: string; readonly memberId: string; readonly appId: string; readonly expiresAt: string }, now?: string): void;
  consumeAppAuthCode?(code: string, state: string, codeVerifier: string, now?: string): MemberAppAuthCode | null;
  pruneExpiredAppAuthCodes?(now?: string): number;
  validateCode(code: string, kind?: 'referral' | 'event' | 'org', now?: string): MemberCodeValidation;
  register(identity: GoogleMemberIdentity, intent: MemberSignupIntent, now?: string, issueInitialKey?: boolean): MemberRegistration;
  publicIdForMember(memberId: string): string | null;
  memberForPublicId(publicId: string): string | null;
  handleForMember(memberId: string): string | null;
  canClaimReservedJoosung(memberId: string): boolean;
  memberForHandle(handle: string): string | null;
  /** `options.ownerUnlocked` = the route verified an owner unlock code; the store still re-checks the owner pin inside the claim. */
  claimHandle(memberId: string, handle: string, previousPublicUserSlug?: string, options?: { readonly ownerUnlocked?: boolean }): string;
  /** MEMBER-HANDLE-OWNER-UNLOCK — is this active member's Google email the pinned owner (same pin as the joosung claim)? */
  isReservedHandleOwner(memberId: string): boolean;
  /**
   * MEMBER-HANDLE-OWNER-UNLOCK — atomically count this member's code attempts since `windowStartsAt` and, under `limit`, record a new
   * audit row and return its id. Over the limit it records a 'rate-limited' row and returns null. No code value is ever stored.
   */
  beginOwnerUnlockAttempt(memberId: string, handle: string, at: string, windowStartsAt: string, limit: number): string | null;
  finishOwnerUnlockAttempt(attemptId: string, outcome: OwnerUnlockOutcome): void;
  ownerUnlockAttempts(memberId: string): Array<{ readonly handle: string; readonly outcome: string; readonly at: string }>;
  /** MEMBER-JOURNEY S2 — read-only: is this public handle free for `memberId` (or anyone)? Taken includes retired slugs. Alternatives only when not ok. */
  handleAvailability(candidate: string, memberId?: string): MemberHandleAvailability;
  /** WEBCHAT-PIN-LEDGER-RECONNECT (OP #104299/#104391) — durable (handle, memberId) claim enumeration for relay reconnect re-pinning; read-only. */
  handleClaims(): Array<{ readonly handle: string; readonly memberId: string }>;
  /** MEMBER-FILE-SPACE-OWNERSHIP: active file space record for a member (null if no handle or revoked). */
  fileSpaceForMember(memberId: string): MemberFileSpaceRecord | null;
  /** MEMBER-FILE-SPACE-OWNERSHIP: file space record for a handle (includes revoked spaces so callers see severance reason). */
  fileSpaceForHandle(handle: string): MemberFileSpaceRecord | null;
  /** MEMBER-FILE-SPACE-OWNERSHIP: idempotently ensure the active file space record for a handle-confirmed member. */
  ensureFileSpaceForMember(
    memberId: string,
    options?: { readonly bucketIsolation?: 'standard' | 'test-isolated'; readonly now?: string },
  ): MemberFileSpaceRecord;
  publicUserSlugForMember(memberId: string): string | null;
  publicUserSlugForApp(appSlug: string): string | null;
  memberForPublicUserSlug(userSlug: string): string | null;
  createMemberKey(memberId: string, name: string, now?: string, deliver?: (issued: IssuedMemberKey) => void): IssuedMemberKey;
  listMemberKeys(memberId: string): MemberKeyInfo[];
  /** Read-only owner/key ID check for server deployment authority; never touches key use time. */
  isActiveMemberKeyId(memberId: string, keyId: string): boolean;
  revokeMemberKey(memberId: string, keyId: string, now?: string): boolean;
  rotateMemberKey(memberId: string, keyId: string, now?: string, deliver?: (issued: IssuedMemberKey) => void): IssuedMemberKey;
  memberForKey(key: string, now?: string): MemberKeyMatch | null;
  mintMemberAccessToken(keyId: string, memberId: string, scopes: string[], ttlSec: number, audience?: string, now?: string): MemberAccessToken;
  memberForAccessToken(token: string, scope: string, audience?: string, now?: string): MemberAccessMatch | null;
  listMemberAccessTokens(memberId: string): Array<{ id: string; scopes: string[]; expiresAt: string; createdAt: string }>;
  revokeMemberAccessToken(memberId: string, tokenId: string, now?: string): boolean;
  memberForGoogleSub(sub: string): MemberProfile | null;
  newsletterPreference(memberId: string): MemberNewsletterPreference | null;
  setNewsletterPreference(memberId: string, preference: MemberNewsletterPreferenceInput, now?: string): MemberNewsletterPreference | null;
  newsletterOptInCount(): number;
  memberPlanForMember(memberId: string): MemberPlanEntitlements | null;
  provisionPlan(input: { readonly plan: string; readonly entitlements: Readonly<Record<string, unknown>> }): void;
  assignPlan(memberId: string, plan: string): boolean;
  appSlotForMember(memberId: string): MemberAppSlot | null;
  /** PERSONAL-APP-SPACE — all app slots owned by this member (oldest first). */
  appSlotsForMember(memberId: string): MemberAppSlot[];
  appSlotById(memberId: string, appId: string): MemberAppSlot | null;
  appSlotBySlug(appSlug: string): MemberAppSlot | null;
  /** PERSONAL-APP-SPACE — max app slots granted by the member's plan (`apps.max` entitlement; 1 when unset). */
  appMaxForMember(memberId: string): number;
  /** `options.appSlug` is the name the member chose; without it the slug stays the legacy member-id hash. */
  createAppSlotForMember(memberId: string, now?: string, options?: { readonly appSlug?: string }): MemberAppSlotCreation;
  appSlugAvailability(rawName: unknown, memberId?: string): MemberAppSlugAvailability;
  /** Rename the member's app slot (specific `appId` when provided, else primary slot). */
  renameAppSlotForMember(memberId: string, rawName: unknown, now?: string, appId?: string): MemberAppSlotRename;
  ensureNativeAppSlotForMember(memberId: string, now?: string): MemberAppSlot | null;
  createSession(memberId: string, now?: string): { token: string; expiresAt: string };
  /** MEMBER-CONNECT-NO-MOUNT — `member connect` session issued from the member and their own slot, not from a mounted app.
   * Same `aps_` shape and 60-minute life as an app owner session; accepted only where an app owner session is
   * (owner check · connector key self-issue). Used when the member's app is not mounted on this host. */
  issueMemberConnectSession?(memberId: string, appId: string, now?: string): { sessionToken: string; expiresAt: string };
  memberForConnectSession?(token: string, now?: string): { memberId: string; appId: string } | null;
  memberForSession(token: string, now?: string): MemberProfile | null;
  revokeSession?(token: string, now?: string): boolean;
  activeSessionDigest(memberId: string, tokenDigest: string, now?: string): boolean;
  reserveEventTry(memberId: string, eventCode: string, maxAttempts: number, now?: string): string | null;
  completeEventTry(reservationId: string, now?: string): boolean;
  releaseEventTry(reservationId: string): boolean;
  requestDeletion(token: string, now?: string): boolean;
  close(): void;
}

const SESSION_TTL_MS = 30 * 24 * 60 * 60_000;
/** Matches the app owner session default (app-auth DEFAULT_SESSION_TTL_MS). */
const CONNECT_SESSION_TTL_MS = 60 * 60_000;
function validNewsletterPreference(value: MemberNewsletterPreferenceInput): boolean {
  return (value.choice === 'opted_in' || value.choice === 'declined') && value.revision === 'newsletter-v1';
}
// Source: KCB try execution is deadline-capped; this lease permits process recovery after a crash.
const MEMBER_TRY_RESERVATION_TTL_MS = 2 * 60_000;
const EVENT_START = '2026-11-13T15:00:00.000Z'; // 2026-11-14 00:00 Asia/Seoul
const EVENT_END = '2026-11-15T15:00:00.000Z';   // 2026-11-16 00:00 Asia/Seoul
const EVENT_WINDOW_ISO_TIMESTAMP = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?(Z|[+-]\d{2}:\d{2})$/; // Source: event-window inputs use ISO 8601 extended date-time form.
const EVENT_FINALIZATION_MS = 14 * 24 * 60 * 60_000;
const HASHED_OAUTH_STATE = /^[a-f0-9]{64}$/;
const APP_AUTH_CODE_CLEANUP_INTERVAL_MS = 60_000;
const APP_AUTH_CODE_VALUE = /^[A-Za-z0-9_-]{32,128}$/;
const APP_AUTH_CODE_CHALLENGE = /^[A-Za-z0-9_-]{43}$/;
const APP_AUTH_CODE_VERIFIER = /^[A-Za-z0-9._~-]{43,128}$/;
export const KAIST_APP_TEMPLATE_SLUG = 'next-app-lecture-scrap';

/** Accept the advertised KCB1114 spellings while preserving every other event code. */
function normalizeEventCode(code: string): string {
  const folded = code.replace(/[\s_-]/g, '').toUpperCase();
  return folded === 'KCB1114' ? 'KCB1114' : code.trim().toUpperCase();
}

function hash(value: string): string { return createHash('sha256').update(value).digest('hex'); }
function iso(value: string | number | Date): string { return new Date(value).toISOString(); }
function eventWindowTimestamp(value: string | undefined, fallback: string): string | null {
  const timestamp = value ?? fallback;
  const match = EVENT_WINDOW_ISO_TIMESTAMP.exec(timestamp);
  if (!match) return null;
  const [, year, month, day, hour, minute, providedSecond, fraction = ''] = match;
  const second = providedSecond ?? '00';
  const datePrefix = `${year}-${month}-${day}T${hour}:${minute}:${second}`;
  const localDateTime = new Date(`${datePrefix}.${fraction.padEnd('000'.length, '0')}Z`);
  if (!Number.isFinite(localDateTime.getTime()) || !localDateTime.toISOString().startsWith(`${datePrefix}.`)) return null;
  const milliseconds = Date.parse(timestamp);
  return Number.isFinite(milliseconds) ? new Date(milliseconds).toISOString() : null;
}
function referralCode(): string { return randomBytes(16).toString('base64url'); }
function base62(bytes: Buffer): string {
  const alphabet = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
  let value = BigInt(`0x${bytes.toString('hex')}`);
  let encoded = '';
  do { encoded = alphabet[Number(value % 62n)]! + encoded; value /= 62n; } while (value > 0n);
  return encoded;
}
function newMemberKey(): string { return `emk_${base62(randomBytes(32))}`; }
function keyDigest(salt: string, key: string): string { return hash(`${salt}:${key}`); }


/** Persistent private member records, short-lived OAuth replay hashes and revocable sessions. */
export function createMemberStore(options: { readonly path?: string; readonly now?: () => number;
  readonly reservedJoosungGoogleEmailSha256?: string } = {}): MemberStore {
  const reservedOwnerHash = options.reservedJoosungGoogleEmailSha256;
  if (reservedOwnerHash !== undefined && !/^[a-f0-9]{64}$/.test(reservedOwnerHash)) {
    throw new Error('invalid reserved handle owner pin');
  }
  const privateDir = join(nexusRootDir(), 'members');
  const path = options.path ?? join(privateDir, 'members.sqlite');
  if (!options.path) {
    mkdirSync(privateDir, { recursive: true, mode: 0o700 });
    chmodSync(privateDir, 0o700);
  } else if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
  const db = new Database(path, { create: true });
  if (path !== ':memory:') chmodSync(path, 0o600);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
  const reservedOwnerMatches = (memberId: string): boolean => {
    if (!reservedOwnerHash) return false;
    const row = db.query('SELECT email FROM members WHERE id = ?').get(memberId) as { email: string } | null;
    return Boolean(row && timingSafeEqual(
      Buffer.from(hash(row.email.trim().toLowerCase()), 'hex'), Buffer.from(reservedOwnerHash, 'hex')));
  };
  db.exec(`
    CREATE TABLE IF NOT EXISTS members (
      id TEXT PRIMARY KEY, google_sub TEXT NOT NULL UNIQUE, email TEXT NOT NULL COLLATE NOCASE UNIQUE,
      name TEXT NOT NULL, referral_code TEXT NOT NULL UNIQUE, invited_by TEXT REFERENCES members(id),
      event_code TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS member_public_ids (
      member_id TEXT PRIMARY KEY REFERENCES members(id), public_id TEXT NOT NULL UNIQUE
    );
    CREATE TABLE IF NOT EXISTS member_handles (
      member_id TEXT PRIMARY KEY REFERENCES members(id), handle TEXT NOT NULL UNIQUE COLLATE NOCASE,
      CHECK(length(handle) BETWEEN 3 AND 30 AND handle GLOB '[a-z]*'
        AND handle NOT GLOB '*[^a-z0-9_]*'
        AND handle NOT GLOB 'em_*' AND handle NOT GLOB 'emk_*' AND handle NOT GLOB 'emt_*')
    );
    CREATE TABLE IF NOT EXISTS member_file_spaces (
      handle TEXT PRIMARY KEY COLLATE NOCASE,
      member_id TEXT NOT NULL REFERENCES members(id),
      private_prefix TEXT NOT NULL,
      public_prefix TEXT NOT NULL,
      bucket_isolation TEXT NOT NULL DEFAULT 'standard' CHECK(bucket_isolation IN ('standard', 'test-isolated')),
      status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active', 'revoked')),
      revoked_reason TEXT CHECK(revoked_reason IS NULL OR revoked_reason IN ('handle-changed', 'member-deleted')),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      revoked_at TEXT
    );
    CREATE INDEX IF NOT EXISTS member_file_spaces_member ON member_file_spaces(member_id, status);
    CREATE TABLE IF NOT EXISTS member_public_user_slugs (
      user_slug TEXT PRIMARY KEY COLLATE NOCASE,
      member_id TEXT NOT NULL REFERENCES members(id),
      retired INTEGER NOT NULL DEFAULT 0 CHECK(retired IN (0,1))
    );
    CREATE UNIQUE INDEX IF NOT EXISTS member_public_user_slugs_active
      ON member_public_user_slugs(member_id) WHERE retired = 0;
    CREATE TABLE IF NOT EXISTS member_referral_codes (
      code TEXT PRIMARY KEY COLLATE BINARY, member_id TEXT NOT NULL REFERENCES members(id),
      created_at TEXT NOT NULL, revoked_at TEXT
    );
    CREATE INDEX IF NOT EXISTS member_referral_codes_owner ON member_referral_codes(member_id, revoked_at);
    CREATE TABLE IF NOT EXISTS member_referrals (
      invitee_id TEXT PRIMARY KEY REFERENCES members(id), inviter_id TEXT NOT NULL REFERENCES members(id),
      code TEXT NOT NULL COLLATE BINARY REFERENCES member_referral_codes(code),
      event_code TEXT, invited_at TEXT NOT NULL,
      CHECK(invitee_id != inviter_id)
    );
    CREATE INDEX IF NOT EXISTS member_referrals_inviter ON member_referrals(inviter_id, invited_at);
    CREATE TABLE IF NOT EXISTS member_plan_catalog (
      plan TEXT PRIMARY KEY, entitlements_json TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS member_plan_assignments (
      member_id TEXT PRIMARY KEY REFERENCES members(id), plan TEXT NOT NULL REFERENCES member_plan_catalog(plan)
    );
    CREATE TABLE IF NOT EXISTS member_consents (
      member_id TEXT NOT NULL REFERENCES members(id), policy TEXT NOT NULL, revision TEXT NOT NULL,
      accepted_at TEXT NOT NULL, PRIMARY KEY (member_id, policy, revision)
    );
    CREATE TABLE IF NOT EXISTS member_newsletter_preferences (
      member_id TEXT PRIMARY KEY REFERENCES members(id) ON DELETE CASCADE,
      choice TEXT NOT NULL CHECK(choice IN ('opted_in', 'declined')),
      revision TEXT NOT NULL CHECK(revision = 'newsletter-v1'),
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS member_event_codes (
      code TEXT PRIMARY KEY COLLATE NOCASE, starts_at TEXT NOT NULL, ends_at TEXT NOT NULL,
      max_uses INTEGER NOT NULL CHECK(max_uses > 0), benefit_kind TEXT NOT NULL CHECK(benefit_kind IN ('non-monetary', 'api-key-grant'))
    );
    CREATE TABLE IF NOT EXISTS member_event_uses (
      code TEXT NOT NULL COLLATE NOCASE REFERENCES member_event_codes(code),
      member_id TEXT NOT NULL REFERENCES members(id), used_at TEXT NOT NULL, finalizes_at TEXT NOT NULL,
      PRIMARY KEY (code, member_id)
    );
    CREATE TABLE IF NOT EXISTS member_event_key_reservations (
      code TEXT NOT NULL COLLATE NOCASE REFERENCES member_event_codes(code),
      member_id TEXT NOT NULL REFERENCES members(id), name TEXT NOT NULL UNIQUE,
      expires_at TEXT NOT NULL, provider_hash TEXT,
      PRIMARY KEY (code, member_id)
    );
    CREATE TABLE IF NOT EXISTS member_app_slots (
      app_id TEXT PRIMARY KEY, member_id TEXT NOT NULL REFERENCES members(id),
      template_slug TEXT NOT NULL, created_at TEXT NOT NULL, lifecycle_event_json TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS member_app_slug_history (
      app_slug TEXT PRIMARY KEY, member_id TEXT NOT NULL REFERENCES members(id), retired_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS member_oauth_consumed_states (
      state_hash TEXT PRIMARY KEY, expires_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS member_app_auth_codes (
      code_hash TEXT PRIMARY KEY, state_hash TEXT NOT NULL, code_challenge TEXT NOT NULL, member_id TEXT NOT NULL REFERENCES members(id),
      app_id TEXT NOT NULL REFERENCES member_app_slots(app_id), expires_at TEXT NOT NULL, consumed_at TEXT
    );
    CREATE INDEX IF NOT EXISTS member_app_auth_codes_expiry ON member_app_auth_codes(expires_at);
    CREATE TABLE IF NOT EXISTS member_oauth_start_attempts (
      network_hash TEXT NOT NULL, requested_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS member_oauth_start_attempts_network_time ON member_oauth_start_attempts(network_hash, requested_at);
    CREATE TABLE IF NOT EXISTS member_sessions (
      token_hash TEXT PRIMARY KEY, member_id TEXT NOT NULL REFERENCES members(id),
      created_at TEXT NOT NULL, expires_at TEXT NOT NULL, revoked_at TEXT
    );
    CREATE INDEX IF NOT EXISTS member_sessions_member ON member_sessions(member_id, expires_at);
    CREATE TABLE IF NOT EXISTS member_connect_sessions (
      token_hash TEXT PRIMARY KEY, member_id TEXT NOT NULL REFERENCES members(id), app_id TEXT NOT NULL,
      created_at TEXT NOT NULL, expires_at TEXT NOT NULL, revoked_at TEXT
    );
    CREATE INDEX IF NOT EXISTS member_connect_sessions_member ON member_connect_sessions(member_id, expires_at);
    CREATE TABLE IF NOT EXISTS member_event_try_attempts (
      id TEXT PRIMARY KEY, member_id TEXT NOT NULL REFERENCES members(id), event_code TEXT NOT NULL,
      requested_at TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'completed' CHECK(status IN ('reserved', 'completed')),
      reservation_expires_at TEXT
    );
    CREATE INDEX IF NOT EXISTS member_event_try_attempts_member ON member_event_try_attempts(member_id, event_code);
    CREATE TABLE IF NOT EXISTS member_key_salts (
      member_id TEXT PRIMARY KEY REFERENCES members(id), salt TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS member_keys (
      id TEXT PRIMARY KEY, member_id TEXT NOT NULL REFERENCES members(id), name TEXT NOT NULL,
      key_hash TEXT NOT NULL, lookup_hash TEXT NOT NULL UNIQUE, created_at TEXT NOT NULL, last_used_at TEXT, revoked_at TEXT
    );
    CREATE INDEX IF NOT EXISTS member_keys_member ON member_keys(member_id, revoked_at);
    CREATE TABLE IF NOT EXISTS member_access_tokens (
      id TEXT PRIMARY KEY, member_id TEXT NOT NULL REFERENCES members(id), key_id TEXT NOT NULL REFERENCES member_keys(id),
      token_hash TEXT NOT NULL, scopes_json TEXT NOT NULL, audience TEXT,
      created_at TEXT NOT NULL, expires_at TEXT NOT NULL, revoked_at TEXT
    );
    CREATE INDEX IF NOT EXISTS member_access_tokens_member ON member_access_tokens(member_id, expires_at);
    CREATE UNIQUE INDEX IF NOT EXISTS member_access_tokens_hash ON member_access_tokens(token_hash);
    CREATE TABLE IF NOT EXISTS member_key_events (
      id TEXT PRIMARY KEY, actor_member_id TEXT NOT NULL REFERENCES members(id), key_id TEXT NOT NULL,
      action TEXT NOT NULL CHECK(action IN ('created', 'revoked', 'rotated-out')), at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS member_deletion_requests (
      id TEXT PRIMARY KEY, member_id TEXT NOT NULL REFERENCES members(id), requested_at TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending', 'completed', 'cancelled'))
    );
    CREATE TABLE IF NOT EXISTS member_owner_unlock_attempts (
      id TEXT PRIMARY KEY, member_id TEXT NOT NULL REFERENCES members(id), handle TEXT NOT NULL,
      outcome TEXT NOT NULL CHECK(outcome IN ('started', 'claimed', 'not-unlockable', 'not-owner', 'bad-code', 'unavailable',
        'claim-failed', 'rate-limited')),
      at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS member_owner_unlock_attempts_member ON member_owner_unlock_attempts(member_id, at);
    DROP TABLE IF EXISTS member_signup_states;
  `);
  const eventCodeSchema = () => (db.query("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'member_event_codes'").get() as { sql: string }).sql;
  if (!eventCodeSchema().includes("'api-key-grant'")) {
    db.exec('PRAGMA foreign_keys = OFF; BEGIN IMMEDIATE;');
    try {
      if (!eventCodeSchema().includes("'api-key-grant'")) db.exec(`
        CREATE TABLE member_event_codes_new (
          code TEXT PRIMARY KEY COLLATE NOCASE, starts_at TEXT NOT NULL, ends_at TEXT NOT NULL,
          max_uses INTEGER NOT NULL CHECK(max_uses > 0),
          benefit_kind TEXT NOT NULL CHECK(benefit_kind IN ('non-monetary', 'api-key-grant'))
        );
        INSERT INTO member_event_codes_new SELECT code, starts_at, ends_at, max_uses, benefit_kind FROM member_event_codes;
        DROP TABLE member_event_codes;
        ALTER TABLE member_event_codes_new RENAME TO member_event_codes;
      `);
      db.exec('COMMIT');
    } catch (error) { db.exec('ROLLBACK'); throw error; }
    finally { db.exec('PRAGMA foreign_keys = ON'); }
  }
  migrateOrgLedger(db);
  // Old referral tables used NOCASE, which made each mixed-case secret accept many spellings.
  // Rebuild both linked tables once, preserving the exact bytes of every issued code and ledger row.
  const referralSchema = (db.query("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'member_referral_codes'").get() as { sql: string }).sql;
  if (/code\s+TEXT\s+PRIMARY KEY\s+COLLATE\s+NOCASE/i.test(referralSchema)) {
    db.exec('PRAGMA foreign_keys = OFF; BEGIN IMMEDIATE;');
    try {
      db.exec(`
        CREATE TABLE member_referral_codes_exact (
          code TEXT PRIMARY KEY COLLATE BINARY, member_id TEXT NOT NULL REFERENCES members(id),
          created_at TEXT NOT NULL, revoked_at TEXT
        );
        INSERT INTO member_referral_codes_exact SELECT code, member_id, created_at, revoked_at FROM member_referral_codes;
        CREATE TABLE member_referrals_exact (
          invitee_id TEXT PRIMARY KEY REFERENCES members(id), inviter_id TEXT NOT NULL REFERENCES members(id),
          code TEXT NOT NULL COLLATE BINARY REFERENCES member_referral_codes(code),
          event_code TEXT, invited_at TEXT NOT NULL, CHECK(invitee_id != inviter_id)
        );
        INSERT INTO member_referrals_exact
          SELECT r.invitee_id, r.inviter_id, c.code, r.event_code, r.invited_at
          FROM member_referrals r JOIN member_referral_codes c ON c.code = r.code COLLATE NOCASE;
      `);
      const oldRows = (db.query('SELECT COUNT(*) AS count FROM member_referrals').get() as { count: number }).count;
      const copiedRows = (db.query('SELECT COUNT(*) AS count FROM member_referrals_exact').get() as { count: number }).count;
      if (oldRows !== copiedRows) throw new Error('referral migration lost ledger rows');
      db.exec(`
        DROP TABLE member_referrals;
        DROP TABLE member_referral_codes;
        ALTER TABLE member_referral_codes_exact RENAME TO member_referral_codes;
        ALTER TABLE member_referrals_exact RENAME TO member_referrals;
        CREATE INDEX member_referral_codes_owner ON member_referral_codes(member_id, revoked_at);
        CREATE INDEX member_referrals_inviter ON member_referrals(inviter_id, invited_at);
      `);
      const foreignKeyErrors = db.query('PRAGMA foreign_key_check').all();
      if (foreignKeyErrors.length) throw new Error(`referral migration foreign key mismatch: ${JSON.stringify(foreignKeyErrors)}`);
      db.exec('COMMIT');
    } catch (error) { db.exec('ROLLBACK'); throw error; }
    finally { db.exec('PRAGMA foreign_keys = ON'); }
  }
  // Preserve existing links and attribution when opening a pre-referral-ledger database.
  db.query(`INSERT OR IGNORE INTO member_referral_codes (code, member_id, created_at)
    SELECT referral_code, id, created_at FROM members`).run();
  db.query(`INSERT OR IGNORE INTO member_referrals (invitee_id, inviter_id, code, event_code, invited_at)
    SELECT invited.id, invited.invited_by, inviter.referral_code, invited.event_code, invited.created_at
    FROM members invited JOIN members inviter ON inviter.id = invited.invited_by
    WHERE invited.invited_by IS NOT NULL AND invited.id != invited.invited_by`).run();
  const handleColumns = db.query('PRAGMA table_info(member_handles)').all() as Array<{ name: string }>;
  if (!handleColumns.some(column => column.name === 'changed_at')) db.exec('ALTER TABLE member_handles ADD COLUMN changed_at TEXT');
  db.exec(`UPDATE member_handles SET changed_at = (
    SELECT created_at FROM member_file_spaces WHERE member_file_spaces.member_id = member_handles.member_id
      AND member_file_spaces.handle = member_handles.handle AND member_file_spaces.status = 'active'
  ) WHERE changed_at IS NULL`);
  db.exec(`CREATE TABLE IF NOT EXISTS member_handle_reservations (
    handle TEXT PRIMARY KEY COLLATE NOCASE, member_id TEXT NOT NULL REFERENCES members(id)
  );
  INSERT OR IGNORE INTO member_handle_reservations (handle, member_id)
    SELECT user_slug, member_id FROM member_public_user_slugs WHERE retired = 1;`);
  const eventTryColumns = db.query('PRAGMA table_info(member_event_try_attempts)').all() as Array<{ name: string }>;
  if (!eventTryColumns.some(column => column.name === 'status')) {
    db.exec("ALTER TABLE member_event_try_attempts ADD COLUMN status TEXT NOT NULL DEFAULT 'completed' CHECK(status IN ('reserved', 'completed'))");
  }
  if (!eventTryColumns.some(column => column.name === 'reservation_expires_at')) {
    db.exec('ALTER TABLE member_event_try_attempts ADD COLUMN reservation_expires_at TEXT');
  }
  db.exec('CREATE INDEX IF NOT EXISTS member_event_try_attempts_reservation_expiry ON member_event_try_attempts(status, reservation_expires_at)');
  // The slug a member CHOSE. `app_id` stays the stable internal id (lifecycle ledger, auth codes); NULL here = the legacy member-id hash slug.
  const appSlotColumns = db.query('PRAGMA table_info(member_app_slots)').all() as Array<{ name: string }>;
  if (!appSlotColumns.some(column => column.name === 'app_slug')) db.exec('ALTER TABLE member_app_slots ADD COLUMN app_slug TEXT');
  // PERSONAL-APP-SPACE: drop legacy `member_id UNIQUE` so a member can own up to plan `apps.max` slots.
  const appSlotsSchema = (db.query("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'member_app_slots'").get() as { sql: string } | null)?.sql ?? '';
  if (/member_id\s+TEXT\s+NOT\s+NULL\s+UNIQUE/i.test(appSlotsSchema)) {
    db.exec('PRAGMA foreign_keys = OFF; BEGIN IMMEDIATE;');
    try {
      db.exec(`
        CREATE TABLE member_app_slots_multi (
          app_id TEXT PRIMARY KEY,
          member_id TEXT NOT NULL REFERENCES members(id),
          template_slug TEXT NOT NULL,
          created_at TEXT NOT NULL,
          lifecycle_event_json TEXT NOT NULL,
          app_slug TEXT
        );
        INSERT INTO member_app_slots_multi (app_id, member_id, template_slug, created_at, lifecycle_event_json, app_slug)
          SELECT app_id, member_id, template_slug, created_at, lifecycle_event_json, app_slug FROM member_app_slots;
      `);
      const oldCount = (db.query('SELECT COUNT(*) AS count FROM member_app_slots').get() as { count: number }).count;
      const newCount = (db.query('SELECT COUNT(*) AS count FROM member_app_slots_multi').get() as { count: number }).count;
      if (oldCount !== newCount) throw new Error('member_app_slots migration lost rows');
      db.exec(`
        DROP TABLE member_app_slots;
        ALTER TABLE member_app_slots_multi RENAME TO member_app_slots;
      `);
      const fkErrors = db.query('PRAGMA foreign_key_check').all();
      if (fkErrors.length) throw new Error(`member_app_slots migration foreign key mismatch: ${JSON.stringify(fkErrors)}`);
      db.exec('COMMIT');
    } catch (error) { db.exec('ROLLBACK'); throw error; }
    finally { db.exec('PRAGMA foreign_keys = ON'); }
  }
  db.exec('CREATE INDEX IF NOT EXISTS member_app_slots_member ON member_app_slots(member_id, created_at)');
  db.exec('CREATE UNIQUE INDEX IF NOT EXISTS member_app_slots_app_slug ON member_app_slots(app_slug) WHERE app_slug IS NOT NULL');
  const appAuthColumns = db.query('PRAGMA table_info(member_app_auth_codes)').all() as Array<{ name: string }>;
  if (!appAuthColumns.some(column => column.name === 'code_challenge')) {
    // Existing installations can have one-time codes from the pre-PKCE schema. A nullable
    // column makes the migration safe; those old rows fail closed because exchange requires a match.
    db.exec('ALTER TABLE member_app_auth_codes ADD COLUMN code_challenge TEXT');
  }
  // 0.3.9 ships only the free plan and an empty entitlement map. Further plans are catalog rows,
  // never branches or numeric limits in application code.
  db.query(`INSERT OR IGNORE INTO member_plan_catalog (plan, entitlements_json) VALUES ('free', '{}')`).run();
  // Existing free members gain relay access through the plan data seam, including upgraded databases.
  db.query(`UPDATE member_plan_catalog SET entitlements_json = json_set(entitlements_json, '$."relay.connect"', json('true'))
    WHERE plan = 'free' AND json_type(entitlements_json, '$."relay.connect"') IS NULL`).run();
  // Free-tier cloud sync quotas live in this catalog row, never in application code.
  // 'secrets' stays explicit opt-in only: no free default row ever carries it (OP #130717 ①).
  // All-or-nothing one-shot fill inside a single transaction: INSERT OR IGNORE picks exactly
  // one winner among concurrent openers — the loser's ignored marker never re-fills and
  // can never crash into the primary key — and only the winner fills. The winner fills only
  // a free row carrying NO backup.* key at all: any present backup key is explicit operator
  // state (a provisionPlan sync removal, individually tuned limits, or a partially migrated
  // row), so the row is left byte-identical and keeps failing closed (quota-unavailable) at
  // read time. A database that already ran the v1 fill ('free-backup-defaults-v1') is DONE
  // migrating forever: its marker says the defaults were offered once, so every later edit —
  // including a full backup.* removal that empties the row again — is explicit operator
  // state. v2 never inserts its marker over a v1 marker and never re-offers defaults there.
  db.exec('CREATE TABLE IF NOT EXISTS member_store_migration (id TEXT PRIMARY KEY)');
  db.exec('BEGIN IMMEDIATE');
  try {
    const marker = db.query(`INSERT OR IGNORE INTO member_store_migration (id)
        SELECT 'free-backup-defaults-v2'
        WHERE NOT EXISTS (SELECT 1 FROM member_store_migration WHERE id = 'free-backup-defaults-v1')`).run();
    if (Number(marker.changes) > 0) {
      db.query(`UPDATE member_plan_catalog SET entitlements_json = json_set(entitlements_json,
          '$.\"backup.sync\"', json('true'),
          '$.\"backup.maxSyncBytes\"', json('268435456'),
          '$.\"backup.maxGenerations\"', json('64'),
          '$.\"backup.dataKinds\"', json('[\"sessions\",\"memory\",\"settings\"]'))
        WHERE plan = 'free'
          AND json_type(entitlements_json, '$.\"backup.sync\"') IS NULL
          AND json_type(entitlements_json, '$.\"backup.maxSyncBytes\"') IS NULL
          AND json_type(entitlements_json, '$.\"backup.maxGenerations\"') IS NULL
          AND json_type(entitlements_json, '$.\"backup.dataKinds\"') IS NULL`).run();
    }
    db.exec('COMMIT');
  } catch (error) { db.exec('ROLLBACK'); throw error; }
  db.query(`INSERT OR IGNORE INTO member_plan_assignments (member_id, plan)
    SELECT id, 'free' FROM members`).run();
  db.exec('BEGIN IMMEDIATE');
  try {
    const missingIds = db.query(`SELECT id FROM members WHERE id NOT IN (SELECT member_id FROM member_public_ids)`).all() as Array<{ id: string }>;
    for (const { id } of missingIds) db.query('INSERT INTO member_public_ids (member_id, public_id) VALUES (?, ?)')
      .run(id, `em_${randomBytes(16).toString('base64url')}`);
    db.exec('COMMIT');
  } catch (error) { db.exec('ROLLBACK'); throw error; }
  const nowMs = options.now ?? Date.now;
  let closed = false;
  const assertOpen = () => { if (closed) throw new Error('member store is closed'); };
  const activeForAuth = (memberId: string): boolean => {
    assertOpen();
    if (!memberId || memberId.length > 256) return false;
    return Boolean(db.query(`SELECT 1 FROM members m WHERE m.id = ? AND NOT EXISTS (
      SELECT 1 FROM member_deletion_requests d WHERE d.member_id = m.id AND d.status IN ('pending', 'completed')
    )`).get(memberId));
  };
  const pruneExpiredAppAuthCodes = (at: string): number => Number(db.query(`DELETE FROM member_app_auth_codes
    WHERE expires_at <= ? OR consumed_at IS NOT NULL`).run(at).changes);
  const appAuthCodeCleanupTimer = setInterval(() => {
    if (closed) return;
    try { pruneExpiredAppAuthCodes(iso(nowMs())); } catch { /* cleanup retries on the next interval or exchange */ }
  }, APP_AUTH_CODE_CLEANUP_INTERVAL_MS);
  appAuthCodeCleanupTimer.unref();

  function profile(row: Record<string, unknown>): MemberProfile {
    return {
      id: String(row.id), email: String(row.email), name: String(row.name), referralCode: String(row.referral_code),
      invitedBy: row.invited_by == null ? null : String(row.invited_by),
      eventCode: row.event_code == null ? null : String(row.event_code), createdAt: String(row.created_at),
    };
  }

  function keyInfo(row: Record<string, unknown>): MemberKeyInfo {
    return { id: String(row.id), name: String(row.name), createdAt: String(row.created_at),
      lastUsedAt: row.last_used_at == null ? null : String(row.last_used_at) };
  }

  function insertMemberKey(memberId: string, name: string, at: string): IssuedMemberKey {
    const exists = db.query('SELECT 1 FROM members WHERE id = ?').get(memberId);
    if (!exists) throw new Error('member not found');
    const salt = db.query('SELECT salt FROM member_key_salts WHERE member_id = ?').get(memberId) as { salt: string } | null;
    const memberSalt = salt?.salt ?? randomBytes(32).toString('hex');
    if (!salt) db.query('INSERT INTO member_key_salts (member_id, salt) VALUES (?, ?)').run(memberId, memberSalt);
    const id = randomUUID();
    const key = newMemberKey();
    // The random 256-bit key has enough entropy for an indexed global digest; the
    // per-member salted digest remains the verifier and raw key is never persisted.
    db.query(`INSERT INTO member_keys (id, member_id, name, key_hash, lookup_hash, created_at) VALUES (?, ?, ?, ?, ?, ?)`)
      .run(id, memberId, name, keyDigest(memberSalt, key), hash(key), at);
    db.query(`INSERT INTO member_key_events (id, actor_member_id, key_id, action, at) VALUES (?, ?, ?, 'created', ?)`)
      .run(randomUUID(), memberId, id, at);
    return { id, name, key, createdAt: at, lastUsedAt: null };
  }

  function insertSession(memberId: string, at: string): { token: string; expiresAt: string } {
    if (!activeForAuth(memberId)) throw new Error('member is not active for session');
    const token = randomBytes(32).toString('base64url');
    const expiresAt = iso(Date.parse(at) + SESSION_TTL_MS);
    db.query('INSERT INTO member_sessions (token_hash, member_id, created_at, expires_at) VALUES (?, ?, ?, ?)').run(hash(token), memberId, at, expiresAt);
    return { token, expiresAt };
  }

  function appSlot(row: Record<string, unknown>): MemberAppSlot {
    let lifecycleEvent: AppLifecycleEvent;
    try { lifecycleEvent = validateAppLifecycleEvent(JSON.parse(String(row.lifecycle_event_json))); }
    catch { throw new Error('member app slot is corrupt'); }
    const appId = String(row.app_id);
    const legacySlug = /^kaist-([a-f0-9]{24})$/.exec(appId)?.[1];
    const chosen = row.app_slug === null || row.app_slug === undefined ? undefined : String(row.app_slug);
    // A stored chosen name must still pass today's rules (and is never the legacy hash space); anything else is a corrupt row.
    const chosenVerdict = chosen === undefined ? undefined : checkAppSlugName(chosen);
    const appSlug = chosen === undefined ? legacySlug : chosenVerdict?.ok && chosenVerdict.slug === chosen && legacySlug !== undefined ? chosen : undefined;
    const memberId = String(row.member_id);
    if (!appSlug || lifecycleEvent.appId !== appId || lifecycleEvent.action !== 'created' || lifecycleEvent.outcome !== 'succeeded') {
      throw new Error('member app slot lifecycle identity mismatch');
    }
    return { appId, appSlug, memberId, templateSlug: String(row.template_slug), createdAt: String(row.created_at), lifecycleEvent };
  }

  function publicUserSlugForMember(memberId: string): string | null {
    const active = db.query('SELECT user_slug FROM member_public_user_slugs WHERE member_id = ? AND retired = 0')
      .get(memberId) as { user_slug: string } | null;
    return active?.user_slug ?? null;
  }

  function readAppSlots(memberId: string): MemberAppSlot[] {
    const rows = db.query('SELECT app_id, app_slug, member_id, template_slug, created_at, lifecycle_event_json FROM member_app_slots WHERE member_id = ? ORDER BY created_at ASC, app_id ASC')
      .all(memberId) as Record<string, unknown>[];
    return rows.map(appSlot);
  }

  function readAppSlot(memberId: string, appId?: string): MemberAppSlot | null {
    const row = (appId !== undefined
      ? db.query('SELECT app_id, app_slug, member_id, template_slug, created_at, lifecycle_event_json FROM member_app_slots WHERE member_id = ? AND app_id = ?').get(memberId, appId)
      : db.query('SELECT app_id, app_slug, member_id, template_slug, created_at, lifecycle_event_json FROM member_app_slots WHERE member_id = ? ORDER BY created_at ASC, app_id ASC LIMIT 1').get(memberId)
    ) as Record<string, unknown> | null;
    return row ? appSlot(row) : null;
  }

  function readAppSlotBySlug(slug: string): MemberAppSlot | null {
    if (/^[a-f0-9]{24}$/.test(slug)) {
      const row = db.query('SELECT app_id, app_slug, member_id, template_slug, created_at, lifecycle_event_json FROM member_app_slots WHERE app_id = ? AND app_slug IS NULL')
        .get('kaist-' + slug) as Record<string, unknown> | null;
      return row ? appSlot(row) : null;
    }
    const verdict = checkAppSlugName(slug);
    if (!verdict.ok || verdict.slug !== slug) return null;
    const row = db.query('SELECT app_id, app_slug, member_id, template_slug, created_at, lifecycle_event_json FROM member_app_slots WHERE app_slug = ?')
      .get(slug) as Record<string, unknown> | null;
    return row ? appSlot(row) : null;
  }

  function readAppMaxForMember(memberId: string): number {
    const row = db.query(`SELECT c.entitlements_json FROM member_plan_assignments a
      JOIN member_plan_catalog c ON c.plan = a.plan WHERE a.member_id = ?`).get(memberId) as { entitlements_json: string } | null;
    if (!row) return 1;
    try {
      const parsed = JSON.parse(row.entitlements_json) as Record<string, unknown>;
      const raw = parsed['apps.max'];
      return typeof raw === 'number' && Number.isSafeInteger(raw) && raw >= 1 ? raw : 1;
    } catch { return 1; }
  }

  /** Is this (already validated) name held by someone else — as a live app name, or as a name another member retired? */
  function slugHeldByOther(slug: string, memberId: string): boolean {
    const live = db.query('SELECT member_id FROM member_app_slots WHERE app_slug = ?').get(slug) as { member_id: string } | null;
    if (live && live.member_id !== memberId) return true;
    const retired = db.query('SELECT member_id FROM member_app_slug_history WHERE app_slug = ?').get(slug) as { member_id: string } | null;
    return Boolean(retired && retired.member_id !== memberId);
  }

  function slugHeldLive(slug: string): boolean {
    return Boolean(db.query('SELECT 1 AS found FROM member_app_slots WHERE app_slug = ?').get(slug));
  }

  /** `chosen` is an already validated, unheld name; first slot uses the legacy member-id hash, additional slots hash memberId+chosen/nonce. */
  function insertAppSlot(memberId: string, at: string, chosen?: string, allowAdditional = false): MemberAppSlot {
    const existing = readAppSlots(memberId);
    if (existing.length > 0 && !allowAdditional) return existing[0]!;
    let appHash = existing.length === 0
      ? hash(memberId).slice(0, 24)
      : hash(`${memberId}:${chosen ?? ''}:${existing.length}:${randomBytes(8).toString('hex')}`).slice(0, 24);
    while (db.query('SELECT 1 FROM member_app_slots WHERE app_id = ?').get(`kaist-${appHash}`)) {
      appHash = hash(`${memberId}:${randomBytes(12).toString('hex')}`).slice(0, 24);
    }
    const appId = `kaist-${appHash}`;
    const appSlug = chosen ?? appHash;
    const lifecycleEvent = createAppLifecycleEvent({ appId, action: 'created', environment: 'live', actor: 'user', occurredAt: at });
    db.query(`INSERT INTO member_app_slots (app_id, app_slug, member_id, template_slug, created_at, lifecycle_event_json)
      VALUES (?, ?, ?, ?, ?, ?)`).run(appId, chosen ?? null, memberId, KAIST_APP_TEMPLATE_SLUG, at, JSON.stringify(lifecycleEvent));
    return { appId, appSlug, memberId, templateSlug: KAIST_APP_TEMPLATE_SLUG, createdAt: at, lifecycleEvent };
  }

  const orgLedger = createOrgLedger(db, {
    assertOpen,
    nowIso: () => iso(nowMs()),
    activeForAuth,
  });

  function validate(code: string, kind?: 'referral' | 'event' | 'org', at = iso(nowMs())): MemberCodeValidation {
    const exact = code.trim();
    if (!exact || exact.length > 80) return { valid: false, reason: 'invalid' };
    if (kind === 'org') return orgLedger.validateOrgCode(exact, at);
    if (kind !== 'event') {
      const referral = db.query('SELECT member_id FROM member_referral_codes WHERE code = ? COLLATE BINARY AND revoked_at IS NULL').get(exact) as { member_id: string } | null;
      if (referral) return { valid: true, kind: 'referral', referredReward: 'none' };
      if (kind === 'referral') return { valid: false, reason: 'invalid' };
    }
    const eventCode = normalizeEventCode(code);
    const event = db.query('SELECT starts_at, ends_at, max_uses, benefit_kind FROM member_event_codes WHERE code = ? COLLATE NOCASE').get(eventCode) as { starts_at: string; ends_at: string; max_uses: number; benefit_kind: string } | null;
    if (event) {
      if (event.benefit_kind !== 'non-monetary') return { valid: false, reason: 'invalid' };
      if (at < event.starts_at || at >= event.ends_at) return { valid: false, reason: 'inactive' };
      const uses = db.query('SELECT COUNT(*) AS count FROM member_event_uses WHERE code = ? COLLATE NOCASE').get(eventCode) as { count: number };
      if (Number(uses.count) >= Number(event.max_uses)) return { valid: false, reason: 'exhausted' };
      return { valid: true, kind: 'event', referredReward: null, benefit: 'non-monetary', finalizesAt: iso(Date.parse(at) + EVENT_FINALIZATION_MS) };
    }
    if (kind === 'event') return { valid: false, reason: 'invalid' };
    return orgLedger.validateOrgCode(exact, at);
  }

  function memberForPublicId(publicId: string): string | null {
    if (!/^[A-Za-z0-9_-]{3,80}$/.test(publicId)) return null;
    const current = db.query('SELECT member_id FROM member_public_ids WHERE public_id = ? COLLATE BINARY')
      .get(publicId) as { member_id: string } | null;
    return current?.member_id ?? null;
  }

  function memberForHandle(handle: string): string | null {
    if (!/^[a-z][a-z0-9_]{2,29}$/.test(handle)) return null;
    return (db.query('SELECT member_id FROM member_handles WHERE handle = ? COLLATE BINARY')
      .get(handle) as { member_id: string } | null)?.member_id ?? null;
  }

  return {
    activeForAuth,
    withActiveForAuth<T>(memberId: string, effect: () => T): { active: true; value: T } | { active: false } {
      assertOpen();
      db.exec('BEGIN IMMEDIATE');
      try {
        if (!activeForAuth(memberId)) { db.exec('COMMIT'); return { active: false }; }
        const value = effect();
        db.exec('COMMIT');
        return { active: true, value };
      } catch (error) { db.exec('ROLLBACK'); throw error; }
    },
    activeReferralCodeForMember(memberId) {
      assertOpen();
      return (db.query(`SELECT code FROM member_referral_codes WHERE member_id = ? AND revoked_at IS NULL
        ORDER BY created_at DESC LIMIT 1`).get(memberId) as { code: string } | null)?.code ?? null;
    },
    referralsForMember(memberId) {
      assertOpen();
      return (db.query(`SELECT invitee_id, code, event_code, invited_at FROM member_referrals
        WHERE inviter_id = ? ORDER BY invited_at, invitee_id`).all(memberId) as Array<{ invitee_id: string; code: string; event_code: string | null; invited_at: string }>)
        .map(row => ({ inviteeId: row.invitee_id, referralCode: row.code, eventCode: row.event_code, invitedAt: row.invited_at }));
    },
    rotateReferralCode(memberId, at = iso(nowMs())) {
      assertOpen();
      db.exec('BEGIN IMMEDIATE');
      try {
        if (!db.query('SELECT 1 FROM members WHERE id = ?').get(memberId)) throw new Error('member not found');
        let code = referralCode();
        while (db.query('SELECT 1 FROM member_referral_codes WHERE code = ? COLLATE BINARY').get(code)) code = referralCode();
        db.query('UPDATE member_referral_codes SET revoked_at = ? WHERE member_id = ? AND revoked_at IS NULL').run(at, memberId);
        db.query('INSERT INTO member_referral_codes (code, member_id, created_at) VALUES (?, ?, ?)').run(code, memberId, at);
        db.query('UPDATE members SET referral_code = ?, updated_at = ? WHERE id = ?').run(code, at, memberId);
        db.exec('COMMIT');
        return code;
      } catch (error) { db.exec('ROLLBACK'); throw error; }
    },
    revokeReferralCode(memberId, at = iso(nowMs())) {
      assertOpen();
      return Number(db.query('UPDATE member_referral_codes SET revoked_at = ? WHERE member_id = ? AND revoked_at IS NULL').run(at, memberId).changes) > 0;
    },
    provisionEventCode(input) {
      assertOpen();
      if (!input.code.trim() || !Number.isSafeInteger(input.maxUses) || input.maxUses < 1) throw new Error('invalid event code configuration');
      const startsAt = eventWindowTimestamp(input.startsAt, EVENT_START);
      const endsAt = eventWindowTimestamp(input.endsAt, EVENT_END);
      if (!startsAt || !endsAt || startsAt >= endsAt) throw new Error('invalid event code configuration');
      const result = db.query(`INSERT INTO member_event_codes (code, starts_at, ends_at, max_uses, benefit_kind)
        VALUES (?, ?, ?, ?, ?) ON CONFLICT(code) DO UPDATE SET
        starts_at = excluded.starts_at, ends_at = excluded.ends_at, max_uses = excluded.max_uses
        WHERE ? IS NULL OR member_event_codes.benefit_kind = excluded.benefit_kind`)
        .run(normalizeEventCode(input.code), startsAt, endsAt, input.maxUses, input.benefitKind ?? 'non-monetary', input.benefitKind ?? null);
      if (!result.changes) throw new Error('event code benefit cannot be changed');
    },
    async reconcileEventApiKey(input) {
      assertOpen();
      const code = normalizeEventCode(input.code);
      const row = db.query('SELECT name, expires_at, provider_hash FROM member_event_key_reservations WHERE code = ? AND member_id = ?').get(code, input.memberId) as { name: string; expires_at: string; provider_hash: string | null } | null;
      if (!row) return { ok: false, reason: 'invalid' };
      if (db.query('SELECT 1 FROM member_event_uses WHERE code = ? AND member_id = ?').get(code, input.memberId)) return { ok: true, status: 'completed' };
      // Do not race an in-flight create: an absent provider listing is conclusive only after expiry.
      if (iso(nowMs()) < row.expires_at) return { ok: false, reason: 'pending' };
      try {
        const matches = (await input.issuer.list()).filter(key => key.name === row.name || (row.provider_hash !== null && key.hash === row.provider_hash));
        for (const key of matches) if (!key.disabled) await input.issuer.disable(key.hash);
        db.query(`DELETE FROM member_event_key_reservations WHERE code = ? AND member_id = ? AND name = ?
          AND NOT EXISTS (SELECT 1 FROM member_event_uses WHERE code = ? AND member_id = ?)`)
          .run(code, input.memberId, row.name, code, input.memberId);
        return { ok: true, status: 'released' };
      } catch {
        return { ok: false, reason: 'pending' };
      }
    },
    async redeemEventApiKey(input) {
      assertOpen();
      const code = normalizeEventCode(input.code);
      const spec = input.policy.llmKeys.openrouter;
      if (!code || code.length > 80 || !spec || spec.delivery !== 'key') return { ok: false, reason: 'invalid' };
      if (input.issuer.list && activeForAuth(input.memberId)) {
        const reservation = db.query('SELECT expires_at FROM member_event_key_reservations WHERE code = ? AND member_id = ? AND provider_hash IS NULL').get(code, input.memberId) as { expires_at: string } | null;
        if (reservation && iso(nowMs()) >= reservation.expires_at) {
          await this.reconcileEventApiKey({ code, memberId: input.memberId, issuer: { list: input.issuer.list.bind(input.issuer), disable: input.issuer.disable.bind(input.issuer) } });
        }
      }
      const at = iso(nowMs());
      const localDate = new Date(Date.parse(at) + input.policy.display.expiryUtcOffsetMinutes * 60_000).toISOString().slice(0, 10);
      const dayEnd = endOfDay(localDate, input.policy.display.expiryUtcOffsetMinutes);
      let expiresAt = dayEnd;
      const name = `${spec.keyNamePrefix}-${randomUUID()}`;
      db.exec('BEGIN IMMEDIATE');
      try {
        const event = db.query('SELECT starts_at, ends_at, max_uses, benefit_kind FROM member_event_codes WHERE code = ? COLLATE NOCASE').get(code) as { starts_at: string; ends_at: string; max_uses: number; benefit_kind: string } | null;
        let reason: 'invalid' | 'inactive' | 'exhausted' | 'already-redeemed' | undefined;
        if (!event || event.benefit_kind !== 'api-key-grant' || !activeForAuth(input.memberId)) reason = 'invalid';
        else if (at < event.starts_at || at >= event.ends_at || at >= dayEnd) reason = 'inactive';
        else if (db.query('SELECT 1 FROM member_event_key_reservations WHERE code = ? AND member_id = ? UNION SELECT 1 FROM member_event_uses WHERE code = ? AND member_id = ?').get(code, input.memberId, code, input.memberId)) reason = 'already-redeemed';
        else {
          const count = db.query(`SELECT (SELECT COUNT(*) FROM member_event_uses WHERE code = ?) +
            (SELECT COUNT(*) FROM member_event_key_reservations WHERE code = ? AND provider_hash IS NULL) AS n`).get(code, code) as { n: number };
          if (count.n >= event.max_uses) reason = 'exhausted';
          expiresAt = event.ends_at < dayEnd ? event.ends_at : dayEnd;
        }
        if (reason) { db.exec('COMMIT'); return { ok: false, reason }; }
        db.query('INSERT INTO member_event_key_reservations (code, member_id, name, expires_at) VALUES (?, ?, ?, ?)').run(code, input.memberId, name, expiresAt);
        db.exec('COMMIT');
      } catch (error) { db.exec('ROLLBACK'); throw error; }
      let issued: { hash: string; key: string };
      try {
        issued = await input.issuer.create({ name, expiresAt, limitUsd: Number(usd(spec.maxPerSeatMicros).slice(1)) });
      } catch (error) {
        if (error instanceof LlmKeyError && error.definitive) {
          db.query('DELETE FROM member_event_key_reservations WHERE code = ? AND member_id = ? AND name = ?').run(code, input.memberId, name);
          return { ok: false, reason: 'provider-error' };
        }
        return { ok: false, reason: 'pending' };
      }
      db.exec('BEGIN IMMEDIATE');
      try {
        const current = db.query('SELECT starts_at, ends_at, benefit_kind FROM member_event_codes WHERE code = ?').get(code) as { starts_at: string; ends_at: string; benefit_kind: string } | null;
        const completedAt = iso(nowMs());
        if (!activeForAuth(input.memberId) || !current || current.benefit_kind !== 'api-key-grant' || completedAt < current.starts_at || completedAt >= current.ends_at || completedAt >= expiresAt) {
          db.exec('ROLLBACK');
          try { await input.issuer.disable(issued.hash); } catch { /* keep the reservation for reconciliation */ }
          return { ok: false, reason: 'pending' };
        }
        db.query('UPDATE member_event_key_reservations SET provider_hash = ? WHERE name = ?').run(issued.hash, name);
        db.query('INSERT INTO member_event_uses (code, member_id, used_at, finalizes_at) VALUES (?, ?, ?, ?)').run(code, input.memberId, at, expiresAt);
        db.exec('COMMIT');
      } catch (error) {
        db.exec('ROLLBACK');
        try { await input.issuer.disable(issued.hash); } catch { /* keep the reservation for reconciliation */ }
        return { ok: false, reason: 'pending' };
      }
      return { ok: true, key: issued.key, expiresAt };
    },
    recordSignupStart(networkKey, at, windowStartsAt, limit) {
      assertOpen();
      const networkHash = hash(networkKey || 'unknown');
      db.exec('BEGIN IMMEDIATE');
      try {
        db.query('DELETE FROM member_oauth_start_attempts WHERE requested_at <= ?').run(windowStartsAt);
        const count = db.query('SELECT COUNT(*) AS count FROM member_oauth_start_attempts WHERE network_hash = ? AND requested_at > ?')
          .get(networkHash, windowStartsAt) as { count: number };
        if (Number(count.count) >= limit) { db.exec('COMMIT'); return false; }
        db.query('INSERT INTO member_oauth_start_attempts (network_hash, requested_at) VALUES (?, ?)').run(networkHash, at);
        db.exec('COMMIT');
        return true;
      } catch (error) { db.exec('ROLLBACK'); throw error; }
    },
    consumeOAuthState(state, expiresAt, at = iso(nowMs())) {
      assertOpen();
      if (!state || state.length > 512 || !HASHED_OAUTH_STATE.test(state)) return false;
      db.exec('BEGIN IMMEDIATE');
      try {
        db.query('DELETE FROM member_oauth_consumed_states WHERE expires_at <= ?').run(at);
        db.query('INSERT INTO member_oauth_consumed_states (state_hash, expires_at) VALUES (?, ?)').run(state, expiresAt);
        db.exec('COMMIT');
        return true;
      } catch (error) {
        db.exec('ROLLBACK');
        if (String(error).includes('UNIQUE constraint failed')) return false;
        throw error;
      }
    },
    createAppAuthCode(input, at = iso(nowMs())) {
      assertOpen();
      if (!APP_AUTH_CODE_VALUE.test(input.code) || !/^[A-Za-z0-9_-]{1,128}$/.test(input.state)
        || !APP_AUTH_CODE_CHALLENGE.test(input.codeChallenge)
        || !input.memberId || !input.appId || !Number.isFinite(Date.parse(input.expiresAt))
        || iso(input.expiresAt) !== input.expiresAt || input.expiresAt <= at) {
        throw new Error('invalid app auth code');
      }
      db.exec('BEGIN IMMEDIATE');
      try {
        if (!activeForAuth(input.memberId)) throw new Error('member is not active for app auth');
        const slot = db.query('SELECT 1 AS found FROM member_app_slots WHERE app_id = ? AND member_id = ?').get(input.appId, input.memberId);
        if (!slot) throw new Error('app auth code owner does not match app slot');
        pruneExpiredAppAuthCodes(at);
        db.query(`INSERT INTO member_app_auth_codes (code_hash, state_hash, code_challenge, member_id, app_id, expires_at)
          VALUES (?, ?, ?, ?, ?, ?)`).run(hash(input.code), hash(input.state), input.codeChallenge, input.memberId, input.appId, input.expiresAt);
        db.exec('COMMIT');
      } catch (error) { db.exec('ROLLBACK'); throw error; }
    },
    consumeAppAuthCode(code, state, codeVerifier, at = iso(nowMs())) {
      assertOpen();
      if (!APP_AUTH_CODE_VALUE.test(code) || !/^[A-Za-z0-9_-]{1,128}$/.test(state) || !APP_AUTH_CODE_VERIFIER.test(codeVerifier)) return null;
      db.exec('BEGIN IMMEDIATE');
      try {
        pruneExpiredAppAuthCodes(at);
        const codeHash = hash(code);
        const codeChallenge = createHash('sha256').update(codeVerifier).digest('base64url');
        const row = db.query(`SELECT app_id, member_id FROM member_app_auth_codes
          WHERE code_hash = ? AND state_hash = ? AND code_challenge = ? AND consumed_at IS NULL AND expires_at > ?`).get(codeHash, hash(state), codeChallenge, at) as
          { app_id: string; member_id: string } | null;
        if (!row) { db.exec('COMMIT'); return null; }
        if (!activeForAuth(row.member_id)) { db.exec('COMMIT'); return null; }
        const updated = db.query(`UPDATE member_app_auth_codes SET consumed_at = ?
          WHERE code_hash = ? AND state_hash = ? AND code_challenge = ? AND consumed_at IS NULL AND expires_at > ?`).run(at, codeHash, hash(state), codeChallenge, at);
        if (Number(updated.changes) !== 1) { db.exec('COMMIT'); return null; }
        db.exec('COMMIT');
        return { appId: row.app_id, memberId: row.member_id };
      } catch (error) { db.exec('ROLLBACK'); throw error; }
    },
    pruneExpiredAppAuthCodes(at = iso(nowMs())) { assertOpen(); return pruneExpiredAppAuthCodes(at); },
    validateCode: validate,
    register(identity, intent, at = iso(nowMs()), issueInitialKey = true) {
      assertOpen();
      if (!identity.sub || !identity.email || !identity.name || identity.emailVerified !== true) throw new Error('verified Google identity required');
      if (intent.newsletterPreference && !validNewsletterPreference(intent.newsletterPreference)) throw new Error('invalid newsletter preference');
      const consents = Object.entries(intent.consents);
      if (!consents.some(([policy, revision]) => policy === 'privacy' && revision.trim())
        || !consents.some(([policy, revision]) => policy === 'terms' && revision.trim())) throw new Error('privacy and terms consent required');
      db.exec('BEGIN IMMEDIATE');
      try {
        // Resolve whether `?code=` (eventCode) or explicit `orgCode` targets an organization signup code.
        let resolvedOrgValidation: Extract<MemberCodeValidation, { valid: true; kind: 'org' }> | undefined;
        let resolvedOrgCode: string | undefined;
        let effectiveEventCodeInput = intent.eventCode;
        if (intent.orgCode) {
          const check = orgLedger.validateOrgCode(intent.orgCode, at);
          if (!check.valid) throw new Error(`org code ${check.reason}`);
          resolvedOrgValidation = check;
          resolvedOrgCode = intent.orgCode.trim().toUpperCase();
        } else if (intent.eventCode) {
          const eventCheck = validate(intent.eventCode, 'event', at);
          if (!eventCheck.valid && eventCheck.reason === 'invalid') {
            const orgCheck = orgLedger.validateOrgCode(intent.eventCode, at);
            if (orgCheck.valid) {
              resolvedOrgValidation = orgCheck;
              resolvedOrgCode = intent.eventCode.trim().toUpperCase();
              effectiveEventCodeInput = undefined;
            }
          }
        }
        const existing = db.query('SELECT * FROM members WHERE google_sub = ?').get(identity.sub) as Record<string, unknown> | null;
        let row: Record<string, unknown>;
        let initialKey: IssuedMemberKey | undefined;
        if (existing) {
          const memberId = String(existing.id);
          if (!activeForAuth(memberId)) throw new Error('member is not active for registration');
          if (intent.referralCode || intent.referrerMemberId || intent.legacyPublicId) throw new Error('existing member cannot accept another referral');
          let eventCode = existing.event_code == null ? null : String(existing.event_code);
          if (effectiveEventCodeInput) {
            const requestedCode = normalizeEventCode(effectiveEventCodeInput);
            if (eventCode && eventCode !== requestedCode) throw new Error('member already used a different event code');
            if (!eventCode) {
              const validation = validate(requestedCode, 'event', at);
              if (!validation.valid) throw new Error(`event code ${validation.reason}`);
              eventCode = requestedCode;
              db.query('UPDATE members SET event_code = ? WHERE id = ?').run(eventCode, memberId);
              db.query('INSERT INTO member_event_uses (code, member_id, used_at, finalizes_at) VALUES (?, ?, ?, ?)')
                .run(eventCode, memberId, at, iso(Date.parse(at) + EVENT_FINALIZATION_MS));
            }
          }
          db.query('UPDATE members SET email = ?, name = ?, updated_at = ? WHERE id = ?').run(identity.email, identity.name, at, memberId);
          row = db.query('SELECT * FROM members WHERE id = ?').get(memberId) as Record<string, unknown>;
          if (eventCode) insertAppSlot(memberId, at);
        } else {
          let inviter: string | null = null;
          if ([intent.referrerMemberId, intent.legacyPublicId, intent.referralCode].filter(Boolean).length > 1)
            throw new Error('ambiguous referral');
          if (intent.referrerMemberId) {
            inviter = memberForHandle(intent.referrerMemberId);
            if (!inviter) throw new Error('invalid member ID');
          }
          if (intent.legacyPublicId) {
            inviter = memberForPublicId(intent.legacyPublicId);
            if (!inviter) throw new Error('invalid legacy member ID');
          }
          if (intent.referralCode) {
            const referral = validate(intent.referralCode, 'referral', at);
            if (!referral.valid) throw new Error('invalid referral code');
            const referrer = db.query('SELECT member_id FROM member_referral_codes WHERE code = ? COLLATE BINARY AND revoked_at IS NULL').get(intent.referralCode.trim()) as { member_id: string } | null;
            inviter = referrer?.member_id ?? null;
          }
          let eventCode: string | null = null;
          if (effectiveEventCodeInput) {
            const event = validate(effectiveEventCodeInput, 'event', at);
            if (!event.valid) throw new Error(`event code ${event.reason}`);
            eventCode = normalizeEventCode(effectiveEventCodeInput);
          }
          const id = randomUUID();
          let ownCode = referralCode();
          while (db.query('SELECT 1 FROM member_referral_codes WHERE code = ? COLLATE BINARY').get(ownCode)) ownCode = referralCode();
          db.query(`INSERT INTO members (id, google_sub, email, name, referral_code, invited_by, event_code, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(id, identity.sub, identity.email, identity.name, ownCode, inviter, eventCode, at, at);
          db.query('INSERT INTO member_public_ids (member_id, public_id) VALUES (?, ?)')
            .run(id, `em_${randomBytes(16).toString('base64url')}`);
          db.query('INSERT INTO member_referral_codes (code, member_id, created_at) VALUES (?, ?, ?)').run(ownCode, id, at);
          if (inviter) {
            // Public links remain valid when legacy invitation codes are rotated or revoked.
            const ledgerCode = intent.referrerMemberId || intent.legacyPublicId
              ? (db.query('SELECT referral_code FROM members WHERE id = ?').get(inviter) as { referral_code: string }).referral_code
              : intent.referralCode!.trim();
            db.query(`INSERT INTO member_referrals (invitee_id, inviter_id, code, event_code, invited_at)
              VALUES (?, ?, ?, ?, ?)`).run(id, inviter, ledgerCode, eventCode, at);
          }
          if (issueInitialKey) initialKey = insertMemberKey(id, 'signup', at);
          row = db.query('SELECT * FROM members WHERE id = ?').get(id) as Record<string, unknown>;
          db.query(`INSERT INTO member_plan_assignments (member_id, plan) VALUES (?, 'free')`).run(id);
          if (eventCode) {
            const finalizesAt = iso(Date.parse(at) + EVENT_FINALIZATION_MS);
            db.query('INSERT INTO member_event_uses (code, member_id, used_at, finalizes_at) VALUES (?, ?, ?, ?)').run(eventCode, id, at, finalizesAt);
            insertAppSlot(id, at);
          }
        }
        const memberId = String(row.id);
        let orgMembership: OrgMembershipRecord | undefined;
        if (resolvedOrgValidation && resolvedOrgCode) {
          orgMembership = orgLedger.joinOrgByValidatedCode(memberId, resolvedOrgValidation, resolvedOrgCode, at).membership;
        }
        let orgSignupRequest: OrgSignupRequestRecord | undefined;
        if (intent.orgSignupRequest) {
          const companyName = intent.orgSignupRequest.companyName.trim();
          const contactNote = intent.orgSignupRequest.contactNote?.trim() || null;
          if (!companyName || companyName.length > 120) throw new Error('invalid org signup request');
          const requestId = `osr_${randomBytes(12).toString('hex')}`;
          db.query(`INSERT INTO org_signup_requests (id, member_id, company_name, contact_note, status, created_at, updated_at)
            VALUES (?, ?, ?, ?, 'pending', ?, ?)`).run(requestId, memberId, companyName, contactNote, at, at);
          orgSignupRequest = { id: requestId, memberId, companyName, contactNote, status: 'pending', createdAt: at, updatedAt: at };
        }
        for (const [policy, revision] of consents) {
          db.query(`INSERT INTO member_consents (member_id, policy, revision, accepted_at) VALUES (?, ?, ?, ?)
            ON CONFLICT(member_id, policy, revision) DO NOTHING`).run(memberId, policy, revision, at);
        }
        if (intent.newsletterPreference) {
          db.query(`INSERT INTO member_newsletter_preferences (member_id, choice, revision, updated_at)
            VALUES (?, ?, ?, ?) ON CONFLICT(member_id) DO UPDATE SET
            choice = excluded.choice, revision = excluded.revision, updated_at = excluded.updated_at`)
            .run(memberId, intent.newsletterPreference.choice, intent.newsletterPreference.revision, at);
        }
        const session = insertSession(memberId, at);
        db.exec('COMMIT');
        return {
          ...profile(row),
          ...(initialKey ? { initialKey } : {}),
          ...(orgMembership ? { orgMembership } : {}),
          ...(orgSignupRequest ? { orgSignupRequest } : {}),
          session,
        };
      } catch (error) { db.exec('ROLLBACK'); throw error; }
    },
    publicIdForMember(memberId) {
      assertOpen();
      const row = db.query('SELECT public_id FROM member_public_ids WHERE member_id = ?').get(memberId) as { public_id: string } | null;
      return row?.public_id ?? null;
    },
    memberForPublicId(publicId) { assertOpen(); return memberForPublicId(publicId); },
    handleForMember(memberId) {
      assertOpen();
      return (db.query('SELECT handle FROM member_handles WHERE member_id = ?').get(memberId) as { handle: string } | null)?.handle ?? null;
    },
    canClaimReservedJoosung(memberId) { assertOpen(); return activeForAuth(memberId) && reservedOwnerMatches(memberId); },
    isReservedHandleOwner(memberId) { assertOpen(); return activeForAuth(memberId) && reservedOwnerMatches(memberId); },
    beginOwnerUnlockAttempt(memberId, handle, at, windowStartsAt, limit) {
      assertOpen();
      const auditHandle = handle.slice(0, 64);
      db.exec('BEGIN IMMEDIATE');
      try {
        const count = db.query(`SELECT COUNT(*) AS n FROM member_owner_unlock_attempts
          WHERE member_id = ? AND at > ? AND outcome != 'rate-limited'`).get(memberId, windowStartsAt) as { n: number };
        const id = randomUUID();
        const limited = Number(count.n) >= limit;
        db.query('INSERT INTO member_owner_unlock_attempts (id, member_id, handle, outcome, at) VALUES (?, ?, ?, ?, ?)')
          .run(id, memberId, auditHandle, limited ? 'rate-limited' : 'started', at);
        db.exec('COMMIT');
        return limited ? null : id;
      } catch (error) { db.exec('ROLLBACK'); throw error; }
    },
    finishOwnerUnlockAttempt(attemptId, outcome) {
      assertOpen();
      db.query(`UPDATE member_owner_unlock_attempts SET outcome = ? WHERE id = ? AND outcome = 'started'`).run(outcome, attemptId);
    },
    ownerUnlockAttempts(memberId) {
      assertOpen();
      return (db.query('SELECT handle, outcome, at FROM member_owner_unlock_attempts WHERE member_id = ? ORDER BY at, rowid')
        .all(memberId) as Array<{ handle: string; outcome: string; at: string }>)
        .map(row => ({ handle: row.handle, outcome: row.outcome, at: row.at }));
    },
    memberForHandle(handle) { assertOpen(); return memberForHandle(handle); },
    publicUserSlugForMember(memberId) { assertOpen(); return publicUserSlugForMember(memberId); },
    publicUserSlugForApp(appSlug) {
      assertOpen();
      // A chosen name is looked up by itself; the legacy hash slug by the internal id (its column stays empty).
      let row: { member_id: string } | null = null;
      if (/^[a-f0-9]{24}$/.test(appSlug)) {
        row = db.query('SELECT member_id FROM member_app_slots WHERE app_id = ? AND app_slug IS NULL').get('kaist-' + appSlug) as { member_id: string } | null;
      } else {
        const verdict = checkAppSlugName(appSlug);
        if (verdict.ok && verdict.slug === appSlug) row = db.query('SELECT member_id FROM member_app_slots WHERE app_slug = ?').get(appSlug) as { member_id: string } | null;
      }
      return row ? publicUserSlugForMember(row.member_id) : null;
    },
    memberForPublicUserSlug(userSlug) {
      assertOpen();
      return (db.query('SELECT member_id FROM member_public_user_slugs WHERE user_slug = ? AND retired = 0')
        .get(userSlug) as { member_id: string } | null)?.member_id ?? null;
    },
    handleAvailability(candidate, memberId) {
      assertOpen();
      const status = (value: string): MemberHandleAvailability['status'] => {
        if (typeof value !== 'string' || !HANDLE_PATTERN.test(value)) return 'invalid';
        const mayHoldJoosung = value === 'joosung' && memberId !== undefined && reservedOwnerMatches(memberId);
        if (isReservedHandle(value, mayHoldJoosung)) return 'reserved';
        const owner = memberForHandle(value);
        if (owner && owner !== memberId) return 'taken';
        const reservation = db.query('SELECT member_id FROM member_handle_reservations WHERE handle = ?').get(value) as { member_id: string } | null;
        if (reservation && (reservation.member_id !== memberId || owner !== memberId)) return 'taken';
        const slug = db.query('SELECT member_id, retired FROM member_public_user_slugs WHERE user_slug = ?').get(value) as { member_id: string; retired: number } | null;
        if (slug && (slug.member_id !== memberId || slug.retired)) return 'taken';
        return 'ok';
      };
      const verdict = status(candidate);
      if (verdict === 'ok') return { status: 'ok', alternatives: [] };
      return { status: verdict, alternatives: suggestAlternatives(candidate, value => status(value) !== 'ok') };
    },
    claimHandle(memberId, requested, previousPublicUserSlug, claimOptions) {
      assertOpen();
      const handle = requested;
      if (!/^[a-z][a-z0-9_]{2,29}$/.test(handle)
        || ['em_', 'emk_', 'emt_'].some(prefix => handle.startsWith(prefix))) throw new Error('invalid member ID');
      const publicLabel = /^[a-z][a-z0-9]{2,19}$/.test(handle);
      db.exec('BEGIN IMMEDIATE');
      try {
        if (!activeForAuth(memberId)) throw new Error('member is not active for handle change');
        const ownerPinned = reservedOwnerMatches(memberId);
        if (isReservedHandle(handle, handle === 'joosung' && ownerPinned, claimOptions?.ownerUnlocked === true && ownerPinned)) {
          throw new Error('reserved member ID');
        }
        const current = db.query('SELECT handle, changed_at FROM member_handles WHERE member_id = ?').get(memberId) as { handle: string; changed_at: string | null } | null;
        const active = db.query('SELECT user_slug FROM member_public_user_slugs WHERE member_id = ? AND retired = 0')
          .get(memberId) as { user_slug: string } | null;
        const migratingLegacy = Boolean(current && current.handle !== handle && publicLabel
          && !/^[a-z][a-z0-9]{2,19}$/.test(current.handle)
          && (!active || active.user_slug === previousPublicUserSlug));
        const changing = Boolean(current && current.handle !== handle);
        if (changing && !publicLabel) throw new Error('invalid member ID');
        if (changing && !migratingLegacy && current) {
          if (current.changed_at !== null) {
            const changedAt = Date.parse(current.changed_at);
            if (!Number.isFinite(changedAt)) throw new Error('invalid handle change timestamp');
            const opens = changedAt + handleChangePolicy.cooldownDays * 24 * 60 * 60 * 1000;
            if (nowMs() < opens) throw new Error(`member ID cannot be changed; available at ${iso(opens)}`);
          }
        }
        if (!changing && active && active.user_slug !== handle && active.user_slug !== previousPublicUserSlug) {
          throw new Error('member ID cannot be changed');
        }
        const existingOwner = memberForHandle(handle);
        if (existingOwner && existingOwner !== memberId) throw new Error('member ID already taken');
        const reserved = db.query('SELECT member_id, retired FROM member_public_user_slugs WHERE user_slug = ?').get(handle) as { member_id: string; retired: number } | null;
        if (reserved && reserved.member_id !== memberId) throw new Error('member ID already taken');
        const reservation = db.query('SELECT member_id FROM member_handle_reservations WHERE handle = ?').get(handle) as { member_id: string } | null;
        if (reservation && reservation.member_id !== memberId) throw new Error('member ID already taken');
        if (publicLabel) {
          // Only trusted server configuration supplies the legacy slug; never request JSON.
          if (previousPublicUserSlug && previousPublicUserSlug !== handle
            && active?.user_slug !== handle && (!changing || migratingLegacy)) {
            if (!/^[a-z0-9](?:[a-z0-9-]{1,18}[a-z0-9])$/.test(previousPublicUserSlug)
              || previousPublicUserSlug.includes('--')) throw new Error('invalid member ID');
            const old = db.query('SELECT member_id, retired FROM member_public_user_slugs WHERE user_slug = ?')
              .get(previousPublicUserSlug) as { member_id: string; retired: number } | null;
            const oldHandleOwner = memberForHandle(previousPublicUserSlug);
            const oldReservation = db.query('SELECT member_id FROM member_handle_reservations WHERE handle = ?').get(previousPublicUserSlug) as { member_id: string } | null;
            // A legacy process-wide label may have been shared by several slots.
            // Never retire another member's binding; reserve it only when unowned.
            if ((!old || old.member_id === memberId) && (!oldHandleOwner || oldHandleOwner === memberId) && (!oldReservation || oldReservation.member_id === memberId)) {
              if (old && !old.retired) db.query('UPDATE member_public_user_slugs SET retired = 1 WHERE user_slug = ? AND member_id = ?')
                .run(previousPublicUserSlug, memberId);
              else if (!old) db.query('INSERT INTO member_public_user_slugs (user_slug, member_id, retired) VALUES (?, ?, 1)')
                .run(previousPublicUserSlug, memberId);
            } else if (active?.user_slug === previousPublicUserSlug) {
              throw new Error('member ID already taken');
            }
          }
          if (changing && current) {
            const oldHandle = db.query('SELECT member_id, retired FROM member_public_user_slugs WHERE user_slug = ?')
              .get(current.handle) as { member_id: string; retired: number } | null;
            if (oldHandle && oldHandle.member_id !== memberId) throw new Error('member ID already taken');
            if (oldHandle && !oldHandle.retired) db.query('UPDATE member_public_user_slugs SET retired = 1 WHERE user_slug = ? AND member_id = ?')
              .run(current.handle, memberId);
            else if (!oldHandle) db.query('INSERT INTO member_public_user_slugs (user_slug, member_id, retired) VALUES (?, ?, 1)')
              .run(current.handle, memberId);
          }
          if (reserved?.retired) db.query('UPDATE member_public_user_slugs SET retired = 0 WHERE user_slug = ? AND member_id = ?').run(handle, memberId);
          if (!reserved) db.query('INSERT INTO member_public_user_slugs (user_slug, member_id, retired) VALUES (?, ?, 0)')
            .run(handle, memberId);
        }
        const spaceAt = iso(nowMs());
        if (changing) {
          db.query('UPDATE member_handles SET handle = ?, changed_at = ? WHERE member_id = ?').run(handle, spaceAt, memberId);
          if (current) {
            db.query(`UPDATE member_file_spaces
              SET status = 'revoked', revoked_reason = 'handle-changed', revoked_at = ?, updated_at = ?
              WHERE handle = ? AND member_id = ? AND status = 'active'`).run(spaceAt, spaceAt, current.handle, memberId);
          }
        } else if (!current) {
          db.query('INSERT INTO member_handles (member_id, handle, changed_at) VALUES (?, ?, ?)').run(memberId, handle, spaceAt);
        } else if (publicLabel && current.changed_at === null && active?.user_slug !== handle) {
          // Confirming a legacy public label starts its cooldown, even when the private handle is unchanged.
          db.query('UPDATE member_handles SET changed_at = ? WHERE member_id = ?').run(spaceAt, memberId);
        }
        db.query('INSERT OR IGNORE INTO member_handle_reservations (handle, member_id) SELECT user_slug, member_id FROM member_public_user_slugs WHERE member_id = ? AND retired = 1').run(memberId);
        // MEMBER-FILE-SPACE-OWNERSHIP: idempotent space record bound to (member_id, handle) upon handle confirmation.
        const existingSpace = db.query('SELECT member_id, status FROM member_file_spaces WHERE handle = ?')
          .get(handle) as { member_id: string; status: string } | null;
        if (!existingSpace) {
          db.query(`INSERT INTO member_file_spaces
            (handle, member_id, private_prefix, public_prefix, bucket_isolation, status, revoked_reason, created_at, updated_at, revoked_at)
            VALUES (?, ?, ?, ?, 'standard', 'active', NULL, ?, ?, NULL)`)
            .run(handle, memberId, `members/${handle}/private`, `members/${handle}/public`, spaceAt, spaceAt);
        } else if (existingSpace.member_id !== memberId) {
          // A restored space can predate the handle ledger. Roll back the entire claim.
          throw new Error('member ID already taken');
        } else if (existingSpace.status === 'active') {
          db.query('UPDATE member_file_spaces SET updated_at = ? WHERE handle = ? AND member_id = ?')
            .run(spaceAt, handle, memberId);
        } else {
          const restored = db.query(`UPDATE member_file_spaces SET status = 'active', revoked_reason = NULL, created_at = ?, updated_at = ?
            WHERE handle = ? AND member_id = ? AND revoked_reason = 'handle-changed'`)
            .run(spaceAt, spaceAt, handle, memberId);
          if (!restored.changes) throw new Error('member ID already taken');
        }
        db.exec('COMMIT');
        return handle;
      } catch (error) { db.exec('ROLLBACK'); throw error; }
    },
    handleClaims() { // WEBCHAT-PIN-LEDGER-RECONNECT — 내구 claim 전체 열거(릴레이 재연결 재핀용, 읽기 전용)
      assertOpen();
      return (db.query('SELECT member_id, handle FROM member_handles').all() as Record<string, unknown>[]).map(
        (row) => ({ handle: String(row.handle), memberId: String(row.member_id) }),
      );
    },
    fileSpaceForMember(memberId) {
      assertOpen();
      if (!activeForAuth(memberId)) return null;
      const row = db.query(`SELECT member_id, handle, private_prefix, public_prefix, bucket_isolation, status, revoked_reason, created_at, updated_at, revoked_at
        FROM member_file_spaces WHERE member_id = ? AND status = 'active' LIMIT 1`).get(memberId) as Record<string, unknown> | null;
      if (!row) return null;
      return {
        memberId: String(row.member_id),
        handle: String(row.handle),
        privatePrefix: String(row.private_prefix),
        publicPrefix: String(row.public_prefix),
        bucketIsolation: row.bucket_isolation === 'test-isolated' ? 'test-isolated' : 'standard',
        status: row.status === 'revoked' ? 'revoked' : 'active',
        revokedReason: row.revoked_reason === 'handle-changed' || row.revoked_reason === 'member-deleted' ? row.revoked_reason : null,
        createdAt: String(row.created_at),
        updatedAt: String(row.updated_at),
        revokedAt: row.revoked_at ? String(row.revoked_at) : null,
      };
    },
    fileSpaceForHandle(handle) {
      assertOpen();
      if (!/^[a-z][a-z0-9_]{2,29}$/.test(handle)) return null;
      const row = db.query(`SELECT member_id, handle, private_prefix, public_prefix, bucket_isolation, status, revoked_reason, created_at, updated_at, revoked_at
        FROM member_file_spaces WHERE handle = ? COLLATE BINARY LIMIT 1`).get(handle) as Record<string, unknown> | null;
      if (!row) return null;
      return {
        memberId: String(row.member_id),
        handle: String(row.handle),
        privatePrefix: String(row.private_prefix),
        publicPrefix: String(row.public_prefix),
        bucketIsolation: row.bucket_isolation === 'test-isolated' ? 'test-isolated' : 'standard',
        status: row.status === 'revoked' ? 'revoked' : 'active',
        revokedReason: row.revoked_reason === 'handle-changed' || row.revoked_reason === 'member-deleted' ? row.revoked_reason : null,
        createdAt: String(row.created_at),
        updatedAt: String(row.updated_at),
        revokedAt: row.revoked_at ? String(row.revoked_at) : null,
      };
    },
    ensureFileSpaceForMember(memberId, spaceOptions) {
      assertOpen();
      const at = spaceOptions?.now ?? iso(nowMs());
      const isolation = spaceOptions?.bucketIsolation ?? 'standard';
      db.exec('BEGIN IMMEDIATE');
      try {
        if (!activeForAuth(memberId)) throw new Error('member is not active for file space');
        const handleRow = db.query('SELECT handle FROM member_handles WHERE member_id = ?').get(memberId) as { handle: string } | null;
        if (!handleRow) throw new Error('member handle must be confirmed before provisioning file space');
        const existing = db.query(`SELECT member_id, handle, private_prefix, public_prefix, bucket_isolation, status, revoked_reason, created_at, updated_at, revoked_at
          FROM member_file_spaces WHERE handle = ? COLLATE BINARY LIMIT 1`).get(handleRow.handle) as Record<string, unknown> | null;
        if (existing) {
          if (String(existing.member_id) !== memberId) throw new Error('member file space owned by another member');
          if (existing.status === 'revoked') throw new Error('member file space is revoked');
          if (spaceOptions?.bucketIsolation && existing.bucket_isolation !== isolation) {
            db.query('UPDATE member_file_spaces SET bucket_isolation = ?, updated_at = ? WHERE handle = ? AND member_id = ?')
              .run(isolation, at, handleRow.handle, memberId);
          }
        } else {
          db.query(`INSERT INTO member_file_spaces
            (handle, member_id, private_prefix, public_prefix, bucket_isolation, status, revoked_reason, created_at, updated_at, revoked_at)
            VALUES (?, ?, ?, ?, ?, 'active', NULL, ?, ?, NULL)`)
            .run(handleRow.handle, memberId, `members/${handleRow.handle}/private`, `members/${handleRow.handle}/public`, isolation, at, at);
        }
        const row = db.query(`SELECT member_id, handle, private_prefix, public_prefix, bucket_isolation, status, revoked_reason, created_at, updated_at, revoked_at
          FROM member_file_spaces WHERE handle = ? COLLATE BINARY LIMIT 1`).get(handleRow.handle) as Record<string, unknown>;
        db.exec('COMMIT');
        return {
          memberId: String(row.member_id),
          handle: String(row.handle),
          privatePrefix: String(row.private_prefix),
          publicPrefix: String(row.public_prefix),
          bucketIsolation: row.bucket_isolation === 'test-isolated' ? 'test-isolated' : 'standard',
          status: row.status === 'revoked' ? 'revoked' : 'active',
          revokedReason: row.revoked_reason === 'handle-changed' || row.revoked_reason === 'member-deleted' ? row.revoked_reason : null,
          createdAt: String(row.created_at),
          updatedAt: String(row.updated_at),
          revokedAt: row.revoked_at ? String(row.revoked_at) : null,
        };
      } catch (error) { db.exec('ROLLBACK'); throw error; }
    },
    createMemberKey(memberId, name, at = iso(nowMs()), deliver) {
      assertOpen();
      if (!/^[A-Za-z0-9][A-Za-z0-9._ -]{0,63}$/.test(name)) throw new Error('invalid member key name');
      db.exec('BEGIN IMMEDIATE');
      try { const issued = insertMemberKey(memberId, name, at); deliver?.(issued); db.exec('COMMIT'); return issued; }
      catch (error) { db.exec('ROLLBACK'); throw error; }
    },
    listMemberKeys(memberId) {
      assertOpen();
      return (db.query(`SELECT id, name, created_at, last_used_at FROM member_keys WHERE member_id = ? AND revoked_at IS NULL ORDER BY created_at, id`)
        .all(memberId) as Record<string, unknown>[]).map(keyInfo);
    },
    isActiveMemberKeyId(memberId, keyId) {
      assertOpen();
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(keyId)) return false;
      const row = db.query('SELECT id, member_id, revoked_at FROM member_keys WHERE id = ? AND member_id = ?')
        .get(keyId, memberId) as { id: string; member_id: string; revoked_at: string | null } | null;
      return Boolean(row && row.revoked_at === null && row.member_id === memberId && row.id === keyId);
    },
    revokeMemberKey(memberId, keyId, at = iso(nowMs())) {
      assertOpen();
      db.exec('BEGIN IMMEDIATE');
      try {
        const changed = Number(db.query(`UPDATE member_keys SET revoked_at = ? WHERE id = ? AND member_id = ? AND revoked_at IS NULL`)
          .run(at, keyId, memberId).changes) > 0;
        if (changed) db.query(`INSERT INTO member_key_events (id, actor_member_id, key_id, action, at) VALUES (?, ?, ?, 'revoked', ?)`)
          .run(randomUUID(), memberId, keyId, at);
        db.exec('COMMIT');
        return changed;
      } catch (error) { db.exec('ROLLBACK'); throw error; }
    },
    rotateMemberKey(memberId, keyId, at = iso(nowMs()), deliver) {
      assertOpen();
      db.exec('BEGIN IMMEDIATE');
      try {
        const row = db.query(`SELECT name FROM member_keys WHERE id = ? AND member_id = ? AND revoked_at IS NULL`)
          .get(keyId, memberId) as { name: string } | null;
        if (!row) throw new Error('member key not found');
        db.query(`UPDATE member_keys SET revoked_at = ? WHERE id = ?`).run(at, keyId);
        db.query(`INSERT INTO member_key_events (id, actor_member_id, key_id, action, at) VALUES (?, ?, ?, 'rotated-out', ?)`)
          .run(randomUUID(), memberId, keyId, at);
        const issued = insertMemberKey(memberId, row.name, at);
        deliver?.(issued);
        db.exec('COMMIT');
        return issued;
      } catch (error) { db.exec('ROLLBACK'); throw error; }
    },
    memberForKey(key, at = iso(nowMs())) {
      assertOpen();
      if (typeof key !== 'string' || !/^emk_[A-Za-z0-9]{1,43}$/.test(key)) return null;
      const row = db.query(`SELECT k.id, k.member_id, k.key_hash, s.salt FROM member_keys k
        JOIN member_key_salts s ON s.member_id = k.member_id
        WHERE k.lookup_hash = ? AND k.revoked_at IS NULL`).get(hash(key)) as
        { id: string; member_id: string; key_hash: string; salt: string } | null;
      if (!row) return null;
      const digest = Buffer.from(keyDigest(row.salt, key), 'hex');
      const stored = Buffer.from(row.key_hash, 'hex');
      const found: MemberKeyMatch | null = stored.length === digest.length && timingSafeEqual(digest, stored)
        ? { memberId: row.member_id, keyId: row.id } : null;
      if (found) db.query('UPDATE member_keys SET last_used_at = ? WHERE id = ?').run(at, found.keyId);
      return found;
    },
    mintMemberAccessToken(keyId, memberId, scopes, ttlSec, audience, at = iso(nowMs())) {
      assertOpen();
      // NUMGUARD: short lived by default; cap at 24h so a leaked token cannot persist indefinitely.
      if (!Number.isSafeInteger(ttlSec) || ttlSec < 1 || ttlSec > 86_400) throw new Error('invalid token ttl');
      if (!Array.isArray(scopes) || scopes.length < 1 || scopes.length > 16 || scopes.some(scope => !/^[a-z]+(?:\.[a-z]+)+$/.test(scope))) throw new Error('invalid scopes');
      if (audience !== undefined && !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(audience)) throw new Error('invalid audience');
      const key = db.query('SELECT 1 FROM member_keys WHERE id = ? AND member_id = ? AND revoked_at IS NULL').get(keyId, memberId);
      if (!key) throw new Error('member key inactive');
      const token = `emt_${base62(randomBytes(32))}`;
      const expiresAt = iso(Date.parse(at) + ttlSec * 1000);
      db.query(`INSERT INTO member_access_tokens (id, member_id, key_id, token_hash, scopes_json, audience, created_at, expires_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(randomUUID(), memberId, keyId, hash(token), JSON.stringify([...new Set(scopes)]), audience ?? null, at, expiresAt);
      return { token, memberId, scopes: [...new Set(scopes)], expiresAt };
    },
    memberForAccessToken(token, scope, audience, at = iso(nowMs())) {
      assertOpen();
      if (!/^emt_[A-Za-z0-9]{1,43}$/.test(token)) return null;
      const digest = Buffer.from(hash(token), 'hex');
      const rows = db.query(`SELECT t.member_id, t.key_id, t.token_hash, t.scopes_json, t.audience, c.entitlements_json FROM member_access_tokens t
        JOIN member_keys k ON k.id = t.key_id AND k.revoked_at IS NULL
        JOIN member_plan_assignments a ON a.member_id = t.member_id
        JOIN member_plan_catalog c ON c.plan = a.plan
        WHERE t.token_hash = ? AND t.revoked_at IS NULL AND t.expires_at > ?`).all(hash(token), at) as Array<{ member_id: string; key_id: string; token_hash: string; scopes_json: string; audience: string | null; entitlements_json: string }>;
      let found: MemberAccessMatch | null = null;
      for (const row of rows) {
        const stored = Buffer.from(row.token_hash, 'hex');
        const matches = stored.length === digest.length && timingSafeEqual(stored, digest);
        if (!matches) continue;
        const scopes = JSON.parse(row.scopes_json) as string[];
        const entitlements = JSON.parse(row.entitlements_json) as Record<string, unknown>;
        if (scopes.includes(scope) && entitlements[scope] === true && (row.audience === null || row.audience === audience))
          found = { memberId: row.member_id, keyId: row.key_id, scopes, audience: row.audience };
      }
      return found;
    },
    listMemberAccessTokens(memberId) {
      assertOpen();
      const rows = db.query(`SELECT id, scopes_json, created_at, expires_at FROM member_access_tokens
        WHERE member_id = ? AND revoked_at IS NULL ORDER BY created_at DESC`).all(memberId) as
        Array<{ id: string; scopes_json: string; created_at: string; expires_at: string }>;
      return rows.map(row => ({ id: row.id, scopes: JSON.parse(row.scopes_json) as string[], createdAt: row.created_at, expiresAt: row.expires_at }));
    },
    revokeMemberAccessToken(memberId, tokenId, at = iso(nowMs())) {
      assertOpen();
      return db.query(`UPDATE member_access_tokens SET revoked_at = ? WHERE id = ? AND member_id = ? AND revoked_at IS NULL`)
        .run(at, tokenId, memberId).changes > 0;
    },
    appSlotForMember(memberId) {
      assertOpen();
      return readAppSlot(memberId);
    },
    appSlotsForMember(memberId) {
      assertOpen();
      return readAppSlots(memberId);
    },
    appSlotById(memberId, appId) {
      assertOpen();
      return readAppSlot(memberId, appId);
    },
    appSlotBySlug(appSlug) {
      assertOpen();
      return readAppSlotBySlug(appSlug);
    },
    appMaxForMember(memberId) {
      assertOpen();
      return readAppMaxForMember(memberId);
    },
    memberForGoogleSub(sub) {
      assertOpen();
      if (!sub || sub.length > 256) return null;
      const row = db.query('SELECT * FROM members WHERE google_sub = ?').get(sub) as Record<string, unknown> | null;
      return row ? profile(row) : null;
    },
    newsletterPreference(memberId) {
      assertOpen();
      const row = db.query('SELECT choice, revision, updated_at FROM member_newsletter_preferences WHERE member_id = ?')
        .get(memberId) as { choice: 'opted_in' | 'declined'; revision: 'newsletter-v1'; updated_at: string } | null;
      return row ? { choice: row.choice, revision: row.revision, updatedAt: row.updated_at } : null;
    },
    setNewsletterPreference(memberId, preference, at = iso(nowMs())) {
      assertOpen();
      if (!validNewsletterPreference(preference)) throw new Error('invalid newsletter preference');
      const updated = db.query(`INSERT INTO member_newsletter_preferences (member_id, choice, revision, updated_at)
        SELECT id, ?, ?, ? FROM members WHERE id = ?
        ON CONFLICT(member_id) DO UPDATE SET choice = excluded.choice, revision = excluded.revision, updated_at = excluded.updated_at`)
        .run(preference.choice, preference.revision, at, memberId);
      return Number(updated.changes) > 0 ? { ...preference, updatedAt: at } : null;
    },
    newsletterOptInCount() {
      assertOpen();
      const row = db.query("SELECT COUNT(*) AS count FROM member_newsletter_preferences WHERE choice = 'opted_in' AND revision = 'newsletter-v1'")
        .get() as { count: number };
      return Number(row.count);
    },
    memberPlanForMember(memberId) {
      assertOpen();
      if (!memberId || memberId.length > 256) return null;
      const row = db.query(`SELECT a.plan, c.entitlements_json FROM member_plan_assignments a
        JOIN member_plan_catalog c ON c.plan = a.plan WHERE a.member_id = ?`).get(memberId) as { plan: string; entitlements_json: string } | null;
      if (!row) return null;
      try {
        const value: unknown = JSON.parse(row.entitlements_json);
        if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
        return { plan: row.plan, entitlements: value as Readonly<Record<string, unknown>> };
      } catch { return null; }
    },
    provisionPlan(input) {
      assertOpen();
      if (!/^[a-z][a-z0-9_-]{0,63}$/.test(input.plan)) throw new Error('invalid member plan key');
      const encoded = JSON.stringify(input.entitlements);
      if (typeof encoded !== 'string') throw new Error('invalid member plan entitlements');
      if (Buffer.byteLength(encoded) > 16 * 1024) throw new Error('member plan entitlements too large');
      db.query(`INSERT INTO member_plan_catalog (plan, entitlements_json) VALUES (?, ?)
        ON CONFLICT(plan) DO UPDATE SET entitlements_json = excluded.entitlements_json`).run(input.plan, encoded);
    },
    assignPlan(memberId, plan) {
      assertOpen();
      const result = db.query(`INSERT INTO member_plan_assignments (member_id, plan) VALUES (?, ?)
        ON CONFLICT(member_id) DO UPDATE SET plan = excluded.plan`).run(memberId, plan);
      return Number(result.changes) > 0;
    },
    createAppSlotForMember(memberId, at = iso(nowMs()), options = {}) {
      assertOpen();
      db.exec('BEGIN IMMEDIATE');
      try {
        const member = db.query('SELECT 1 AS found FROM members WHERE id = ?').get(memberId);
        if (!member) { db.exec('COMMIT'); return { outcome: 'member-not-found' }; }
        const maxApps = readAppMaxForMember(memberId);
        const existing = readAppSlots(memberId);
        if (existing.length >= maxApps) {
          db.exec('COMMIT');
          if (maxApps === 1 && existing[0]) return { outcome: 'already-exists', slot: existing[0] };
          return { outcome: 'slot-limit-reached', limit: maxApps };
        }
        // MEMBER-APP-ADDRESS-NO-INVITE-1213: no event-code gate — every member may open an app address.
        let chosen: string | undefined;
        if (options.appSlug !== undefined) {
          const verdict = checkAppSlugName(options.appSlug);
          if (!verdict.ok) { db.exec('COMMIT'); return { outcome: 'slug-invalid', reason: verdict.reason }; }
          if (slugHeldLive(verdict.slug) || slugHeldByOther(verdict.slug, memberId)) {
            db.exec('COMMIT');
            return { outcome: 'slug-taken' };
          }
          chosen = verdict.slug;
        }
        const slot = insertAppSlot(memberId, at, chosen, maxApps > 1);
        db.exec('COMMIT');
        return { outcome: 'created', slot };
      } catch (error) { db.exec('ROLLBACK'); throw error; }
    },
    appSlugAvailability(rawName, memberId) {
      assertOpen();
      const verdict = checkAppSlugName(rawName);
      if (!verdict.ok) return { available: false, reason: verdict.reason };
      return slugHeldByOther(verdict.slug, memberId ?? '') ? { available: false, reason: 'taken' } : { available: true, slug: verdict.slug };
    },
    renameAppSlotForMember(memberId, rawName, at = iso(nowMs()), appId) {
      assertOpen();
      db.exec('BEGIN IMMEDIATE');
      try {
        if (!activeForAuth(memberId)) { db.exec('COMMIT'); return { outcome: 'member-not-found' }; }
        const current = readAppSlot(memberId, appId);
        if (!current) { db.exec('COMMIT'); return { outcome: 'app-slot-not-found' }; }
        const verdict = checkAppSlugName(rawName);
        if (!verdict.ok) { db.exec('COMMIT'); return { outcome: 'slug-invalid', reason: verdict.reason }; }
        if (verdict.slug === current.appSlug) { db.exec('COMMIT'); return { outcome: 'unchanged', slot: current }; }
        if (slugHeldLive(verdict.slug) || slugHeldByOther(verdict.slug, memberId)) { db.exec('COMMIT'); return { outcome: 'slug-taken' }; }
        const retiredCount = Number((db.query('SELECT COUNT(*) AS count FROM member_app_slug_history WHERE member_id = ?').get(memberId) as { count: number }).count);
        const reclaiming = Boolean(db.query('SELECT 1 AS found FROM member_app_slug_history WHERE app_slug = ? AND member_id = ?').get(verdict.slug, memberId));
        if (!reclaiming && retiredCount >= MAX_RETIRED_APP_SLUGS) { db.exec('COMMIT'); return { outcome: 'rename-limit' }; }
        // The name being left stays reserved to this member, so nobody else can take over an address people may still know.
        db.query('DELETE FROM member_app_slug_history WHERE app_slug = ?').run(verdict.slug);
        db.query('INSERT OR REPLACE INTO member_app_slug_history (app_slug, member_id, retired_at) VALUES (?, ?, ?)').run(current.appSlug, memberId, at);
        db.query('UPDATE member_app_slots SET app_slug = ? WHERE member_id = ? AND app_id = ?').run(verdict.slug, memberId, current.appId);
        // One-time app auth codes were minted for the old address; they must not outlive it.
        db.query('DELETE FROM member_app_auth_codes WHERE member_id = ? AND app_id = ?').run(memberId, current.appId);
        const slot = readAppSlot(memberId, current.appId);
        if (!slot) throw new Error('member app slot disappeared during rename');
        db.exec('COMMIT');
        return { outcome: 'renamed', slot, previousAppSlug: current.appSlug };
      } catch (error) { db.exec('ROLLBACK'); throw error; }
    },
    ensureNativeAppSlotForMember(memberId, at = iso(nowMs())) {
      assertOpen();
      db.exec('BEGIN IMMEDIATE');
      try {
        const existing = readAppSlot(memberId);
        if (existing) { db.exec('COMMIT'); return existing; }
        if (!activeForAuth(memberId)) { db.exec('COMMIT'); return null; }
        const slot = insertAppSlot(memberId, at);
        db.exec('COMMIT');
        return slot;
      } catch (error) { db.exec('ROLLBACK'); throw error; }
    },
    createSession(memberId, at = iso(nowMs())) {
      assertOpen();
      db.exec('BEGIN IMMEDIATE');
      try {
        const session = insertSession(memberId, at);
        db.exec('COMMIT');
        return session;
      } catch (error) { db.exec('ROLLBACK'); throw error; }
    },
    issueMemberConnectSession(memberId, appId, at = iso(nowMs())) {
      assertOpen();
      db.exec('BEGIN IMMEDIATE');
      try {
        if (!activeForAuth(memberId)) throw new Error('member is not active for session');
        const slot = db.query('SELECT app_id FROM member_app_slots WHERE member_id = ? AND app_id = ?').get(memberId, appId) as { app_id: string } | null;
        if (!slot) throw new Error('member app slot mismatch');
        db.query('DELETE FROM member_connect_sessions WHERE expires_at <= ?').run(at);
        const sessionToken = 'aps_' + randomBytes(32).toString('base64url');
        const expiresAt = iso(Date.parse(at) + CONNECT_SESSION_TTL_MS);
        db.query('INSERT INTO member_connect_sessions (token_hash, member_id, app_id, created_at, expires_at) VALUES (?, ?, ?, ?, ?)')
          .run(hash(sessionToken), memberId, appId, at, expiresAt);
        db.exec('COMMIT');
        return { sessionToken, expiresAt };
      } catch (error) { db.exec('ROLLBACK'); throw error; }
    },
    memberForConnectSession(token, at = iso(nowMs())) {
      assertOpen();
      if (!token || token.length > 512 || !token.startsWith('aps_')) return null;
      const row = db.query(`SELECT s.member_id, s.app_id FROM member_connect_sessions s
        JOIN member_app_slots a ON a.member_id = s.member_id AND a.app_id = s.app_id
        WHERE s.token_hash = ? AND s.revoked_at IS NULL AND s.expires_at > ?`).get(hash(token), at) as { member_id: string; app_id: string } | null;
      if (!row || !activeForAuth(row.member_id)) return null;
      return { memberId: row.member_id, appId: row.app_id };
    },
    memberForSession(token, at = iso(nowMs())) {
      assertOpen();
      if (!token || token.length > 512) return null;
      const row = db.query(`SELECT m.* FROM member_sessions s JOIN members m ON m.id = s.member_id
        WHERE s.token_hash = ? AND s.revoked_at IS NULL AND s.expires_at > ?
          AND NOT EXISTS (SELECT 1 FROM member_deletion_requests d
            WHERE d.member_id = m.id AND d.status IN ('pending', 'completed'))`).get(hash(token), at) as Record<string, unknown> | null;
      return row ? profile(row) : null;
    },
    revokeSession(token, at = iso(nowMs())) {
      assertOpen();
      if (!token || token.length > 512) return false;
      const changes = Number(
        db.query(`UPDATE member_sessions SET revoked_at = ?
          WHERE token_hash = ? AND revoked_at IS NULL AND expires_at > ?`).run(at, hash(token), at).changes,
      );
      return changes > 0;
    },
    activeSessionDigest(memberId, tokenDigest, at = iso(nowMs())) {
      assertOpen();
      if (!/^[a-f0-9]{64}$/.test(tokenDigest) || !activeForAuth(memberId)) return false;
      return !!db.query(`SELECT 1 FROM member_sessions
        WHERE token_hash = ? AND member_id = ? AND revoked_at IS NULL AND expires_at > ?`).get(tokenDigest, memberId, at);
    },
    reserveEventTry(memberId, eventCode, maxAttempts, at = iso(nowMs())) {
      assertOpen();
      if (!Number.isSafeInteger(maxAttempts) || maxAttempts < 1) return null;
      db.exec('BEGIN IMMEDIATE');
      try {
        db.query(`DELETE FROM member_event_try_attempts WHERE status = 'reserved' AND reservation_expires_at <= ?`).run(at);
        const member = db.query('SELECT event_code FROM members WHERE id = ?').get(memberId) as { event_code: string | null } | null;
        const count = db.query('SELECT count(*) AS n FROM member_event_try_attempts WHERE member_id = ? AND event_code = ?')
          .get(memberId, eventCode) as { n: number };
        if (member?.event_code?.toUpperCase() !== eventCode.toUpperCase() || count.n >= maxAttempts) {
          db.exec('COMMIT');
          return null;
        }
        const reservationId = randomUUID();
        const expiresAt = iso(Date.parse(at) + MEMBER_TRY_RESERVATION_TTL_MS);
        db.query(`INSERT INTO member_event_try_attempts (id, member_id, event_code, requested_at, status, reservation_expires_at)
          VALUES (?, ?, ?, ?, 'reserved', ?)`).run(reservationId, memberId, eventCode, at, expiresAt);
        db.exec('COMMIT');
        return reservationId;
      } catch (error) { db.exec('ROLLBACK'); throw error; }
    },
    completeEventTry(reservationId, at = iso(nowMs())) {
      assertOpen();
      return Number(db.query(`UPDATE member_event_try_attempts SET status = 'completed', reservation_expires_at = NULL
        WHERE id = ? AND status = 'reserved' AND reservation_expires_at > ?`).run(reservationId, at).changes) > 0;
    },
    releaseEventTry(reservationId) {
      assertOpen();
      return Number(db.query(`DELETE FROM member_event_try_attempts WHERE id = ? AND status = 'reserved'`).run(reservationId).changes) > 0;
    },
    requestDeletion(token, at = iso(nowMs())) {
      assertOpen();
      const session = db.query('SELECT member_id FROM member_sessions WHERE token_hash = ? AND revoked_at IS NULL AND expires_at > ?').get(hash(token), at) as { member_id: string } | null;
      if (!session) return false;
      db.exec('BEGIN IMMEDIATE');
      try {
        db.query(`INSERT INTO member_deletion_requests (id, member_id, requested_at) VALUES (?, ?, ?)`)
          .run(randomUUID(), session.member_id, at);
        db.query('UPDATE member_sessions SET revoked_at = ? WHERE member_id = ? AND revoked_at IS NULL').run(at, session.member_id);
        db.query('UPDATE member_connect_sessions SET revoked_at = ? WHERE member_id = ? AND revoked_at IS NULL').run(at, session.member_id);
        db.query(`UPDATE member_file_spaces
          SET status = 'revoked', revoked_reason = 'member-deleted', revoked_at = ?, updated_at = ?
          WHERE member_id = ? AND status = 'active'`).run(at, at, session.member_id);
        db.exec('COMMIT');
        return true;
      } catch (error) { db.exec('ROLLBACK'); throw error; }
    },
    close() { if (!closed) { closed = true; clearInterval(appAuthCodeCleanupTimer); db.close(); } },
    createOrg: orgLedger.createOrg,
    getOrg: orgLedger.getOrg,
    getOrgEnterpriseTerms(idOrSlug, locale) {
      const organization = orgLedger.getOrg(idOrSlug);
      return organization ? { organization, consent: ENTERPRISE_CONSENT_COPY[locale] } : null;
    },
    listOrgs: orgLedger.listOrgs,
    updateOrgPlan: orgLedger.updateOrgPlan,
    updateOrgStatus: orgLedger.updateOrgStatus,
    issueOrgSignupCode: orgLedger.issueOrgSignupCode,
    revokeOrgSignupCode: orgLedger.revokeOrgSignupCode,
    listOrgSignupCodes: orgLedger.listOrgSignupCodes,
    redeemOrgSignupCode: orgLedger.redeemOrgSignupCode,
    listOrgsForMember: orgLedger.listOrgsForMember,
    addOrgMember: orgLedger.addOrgMember,
    setOrgMemberRole: orgLedger.setOrgMemberRole,
    removeOrgMember: orgLedger.removeOrgMember,
    listOrgMembers: orgLedger.listOrgMembers,
    orgsForMember: orgLedger.orgsForMember,
    createOrgSignupRequest: orgLedger.createOrgSignupRequest,
    listOrgSignupRequests: orgLedger.listOrgSignupRequests,
    updateOrgSignupRequestStatus: orgLedger.updateOrgSignupRequestStatus,
  };
}
