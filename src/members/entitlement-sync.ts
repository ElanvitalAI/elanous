import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { createMemberTierStore, defaultMemberTierLedgerPath } from './tier-store.js';

export type EntitlementValue = boolean | number | string;
export type EntitlementSet = readonly string[] | Readonly<Record<string, EntitlementValue>>;

export interface EntitlementDocument {
  readonly plan: string;
  readonly entitlements: EntitlementSet;
  readonly issuedAt: string | number;
  readonly expiresAt: string | number;
  readonly sig: string;
}

export type UnsignedEntitlementDocument = Omit<EntitlementDocument, 'sig'>;

export interface EntitlementOfflineGracePolicy {
  /** Injected offline grace duration in milliseconds after expiresAt. */
  readonly offlineGraceMs: number;
}

export interface EntitlementSyncOptions {
  /** Fetch the latest signed entitlement document from the member server. */
  readonly fetchEntitlements: () => Promise<unknown> | unknown;
  /** Injected HMAC-SHA256 verification key. Never logged or included in errors. */
  readonly hmacKey: string | Uint8Array;
  /** Injected offline grace policy (no hardcoded numeric limits). */
  readonly policy: EntitlementOfflineGracePolicy;
  /** Injected clock returning epoch milliseconds. */
  readonly now?: () => number;
  /** Target member-tier.json path (defaults to elanousStateRoot()/member-tier.json). */
  readonly ledgerPath?: string;
  /** Previously verified entitlement document eligible for offline grace if valid. */
  readonly previousVerifiedDoc?: EntitlementDocument | null;
}

export type EntitlementVerificationReason =
  | 'ok'
  | 'malformed-document'
  | 'invalid-signature'
  | 'expired';

export interface EntitlementVerifyResult {
  readonly valid: boolean;
  readonly reason: EntitlementVerificationReason;
  readonly document?: EntitlementDocument;
}

export type EntitlementSyncSource = 'synced' | 'offline-grace' | 'free-fallback';

export interface EntitlementSyncResult {
  readonly ok: boolean;
  readonly tier: string;
  readonly source: EntitlementSyncSource;
  readonly locked: false;
  readonly fileWritten: boolean;
  readonly ledgerPath: string;
  readonly reason: EntitlementVerificationReason | 'network-error';
}

function parseTimestampMs(value: unknown): number | null {
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : null;
  }
  if (typeof value === 'string' && value.trim().length > 0) {
    const ms = Date.parse(value);
    return Number.isFinite(ms) ? ms : null;
  }
  return null;
}

function isEntitlementSet(value: unknown): value is EntitlementSet {
  if (Array.isArray(value)) {
    return value.every((item) => typeof item === 'string');
  }
  if (value !== null && typeof value === 'object') {
    return Object.values(value).every(
      (v) => typeof v === 'boolean' || typeof v === 'number' || typeof v === 'string',
    );
  }
  return false;
}

function canonicalizeValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(canonicalizeValue);
  }
  if (value !== null && typeof value === 'object') {
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      sorted[key] = canonicalizeValue((value as Record<string, unknown>)[key]);
    }
    return sorted;
  }
  return value;
}

/** Deterministic JSON serialization of the signed fields { plan, entitlements, issuedAt, expiresAt }. */
export function canonicalEntitlementPayload(doc: UnsignedEntitlementDocument): string {
  return JSON.stringify(
    canonicalizeValue({
      plan: doc.plan,
      entitlements: doc.entitlements,
      issuedAt: doc.issuedAt,
      expiresAt: doc.expiresAt,
    }),
  );
}

/** Compute hex-encoded HMAC-SHA256 signature for an unsigned entitlement document. */
export function signEntitlementDocument(
  doc: UnsignedEntitlementDocument,
  hmacKey: string | Uint8Array,
): string {
  return createHmac('sha256', hmacKey)
    .update(canonicalEntitlementPayload(doc))
    .digest('hex');
}

function hasValidStructure(raw: unknown): raw is EntitlementDocument {
  if (raw === null || typeof raw !== 'object') return false;
  const candidate = raw as Record<string, unknown>;
  if (typeof candidate.plan !== 'string' || candidate.plan.trim().length === 0) return false;
  if (!isEntitlementSet(candidate.entitlements)) return false;
  const issuedMs = parseTimestampMs(candidate.issuedAt);
  const expiresMs = parseTimestampMs(candidate.expiresAt);
  if (issuedMs === null || expiresMs === null || expiresMs < issuedMs) return false;
  if (typeof candidate.sig !== 'string' || candidate.sig.trim().length === 0) return false;
  return true;
}

function verifySignature(doc: EntitlementDocument, hmacKey: string | Uint8Array): boolean {
  const expectedHex = signEntitlementDocument(
    {
      plan: doc.plan,
      entitlements: doc.entitlements,
      issuedAt: doc.issuedAt,
      expiresAt: doc.expiresAt,
    },
    hmacKey,
  );
  const actualBuf = Buffer.from(doc.sig.trim().toLowerCase(), 'utf8');
  const expectedBuf = Buffer.from(expectedHex, 'utf8');
  if (actualBuf.length !== expectedBuf.length) return false;
  return timingSafeEqual(actualBuf, expectedBuf);
}

/**
 * Verify a signed entitlement document against an injected HMAC-SHA256 key and clock.
 * Never embeds keys, signatures, or raw payload bytes in its return value.
 */
export function verifyEntitlementDocument(
  raw: unknown,
  hmacKey: string | Uint8Array,
  options: { readonly now?: () => number; readonly graceMs?: number } = {},
): EntitlementVerifyResult {
  if (!hasValidStructure(raw)) {
    return { valid: false, reason: 'malformed-document' };
  }
  if (!verifySignature(raw, hmacKey)) {
    return { valid: false, reason: 'invalid-signature' };
  }
  const nowMs = (options.now ?? Date.now)();
  const expiresMs = parseTimestampMs(raw.expiresAt)!;
  const graceMs = options.graceMs ?? 0;
  if (!Number.isFinite(graceMs) || graceMs < 0 || nowMs > expiresMs + graceMs) {
    return { valid: false, reason: 'expired' };
  }
  return { valid: true, reason: 'ok', document: raw };
}

/** Atomically write {"tier": plan} to member-tier.json via same-directory 0600 temp file + rename. */
export function writeMemberTierAtomic(ledgerPath: string, tier: string): void {
  const dir = dirname(ledgerPath);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tmpPath = join(
    dir,
    `.member-tier.${process.pid}.${Date.now()}.${randomBytes(6).toString('hex')}.tmp`,
  );
  const payload = `${JSON.stringify({ tier })}\n`;
  try {
    writeFileSync(tmpPath, payload, { encoding: 'utf8', mode: 0o600 });
    chmodSync(tmpPath, 0o600);
    renameSync(tmpPath, ledgerPath);
  } catch (err) {
    try {
      unlinkSync(tmpPath);
    } catch {
      /* best-effort cleanup */
    }
    throw err;
  }
}

/**
 * Sync member entitlements from the server to member-tier.json.
 * - Valid document: atomically writes {"tier": plan} with 0600 permissions.
 * - Network error: preserves a previously verified paid tier while within injected offlineGraceMs,
 *   otherwise falls back to 'free' without locking features.
 * - Signature mismatch / malformed / expired: never applies offline grace; falls back to 'free'
 *   without locking features.
 */
export async function syncMemberEntitlements(
  options: EntitlementSyncOptions,
): Promise<EntitlementSyncResult> {
  const now = options.now ?? Date.now;
  const ledgerPath = options.ledgerPath ?? defaultMemberTierLedgerPath();

  let rawDoc: unknown;
  let failureReason: EntitlementVerificationReason | 'network-error' = 'ok';

  try {
    rawDoc = await options.fetchEntitlements();
  } catch {
    failureReason = 'network-error';
  }

  if (failureReason === 'ok') {
    const verified = verifyEntitlementDocument(rawDoc, options.hmacKey, { now });
    if (verified.valid && verified.document) {
      writeMemberTierAtomic(ledgerPath, verified.document.plan);
      return {
        ok: true,
        tier: verified.document.plan,
        source: 'synced',
        locked: false,
        fileWritten: true,
        ledgerPath,
        reason: 'ok',
      };
    }
    failureReason = verified.reason;
  }

  if (failureReason === 'network-error' && options.previousVerifiedDoc) {
    const graceCheck = verifyEntitlementDocument(options.previousVerifiedDoc, options.hmacKey, {
      now,
      graceMs: options.policy.offlineGraceMs,
    });
    if (graceCheck.valid && graceCheck.document) {
      const currentTier = createMemberTierStore({ ledgerPath }).currentTier();
      let fileWritten = false;
      if (currentTier !== graceCheck.document.plan) {
        writeMemberTierAtomic(ledgerPath, graceCheck.document.plan);
        fileWritten = true;
      }
      return {
        ok: true,
        tier: graceCheck.document.plan,
        source: 'offline-grace',
        locked: false,
        fileWritten,
        ledgerPath,
        reason: failureReason,
      };
    }
  }

  let fileWritten = false;
  if (existsSync(ledgerPath)) {
    writeMemberTierAtomic(ledgerPath, 'free');
    fileWritten = true;
  }

  return {
    ok: false,
    tier: 'free',
    source: 'free-fallback',
    locked: false,
    fileWritten,
    ledgerPath,
    reason: failureReason,
  };
}
