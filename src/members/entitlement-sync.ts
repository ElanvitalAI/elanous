import { createPublicKey, verify } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { randomUUID } from 'node:crypto';
import { defaultMemberTierLedgerPath } from './tier-store.js';
import { memberDevicePolicy } from './member-device-policy.js';
export type EntitlementSet = Readonly<Record<string, unknown>>;
export interface EntitlementDocument {
  readonly schema: 'member-entitlements@1';
  readonly keyId: string;
  readonly memberFingerprint: string;
  readonly plan: string;
  readonly entitlements: EntitlementSet;
  readonly issuedAt: string;
  readonly refreshAfter: string;
  readonly expiresAt: string;
  readonly sig: string;
}
export type UnsignedEntitlementDocument = Omit<EntitlementDocument, 'sig'>;
function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') return Object.fromEntries(Object.keys(value).sort().map(k => [k, canonical((value as Record<string, unknown>)[k])]));
  return value;
}
export function canonicalEntitlementPayload(doc: UnsignedEntitlementDocument): string {
  return JSON.stringify(canonical({ schema: doc.schema, keyId: doc.keyId, memberFingerprint: doc.memberFingerprint,
    plan: doc.plan, entitlements: doc.entitlements, issuedAt: doc.issuedAt, refreshAfter: doc.refreshAfter, expiresAt: doc.expiresAt }));
}
export type EntitlementVerificationReason = 'ok' | 'malformed-document' | 'invalid-signature' | 'unknown-key' | 'wrong-member' | 'future-document' | 'expired-document';
export interface VerifyEntitlementOptions {
  memberFingerprint?: string;
  now?: () => number;
}
export function verifyEntitlementDocument(raw: unknown, publicKeys: Readonly<Record<string, string>>, options: VerifyEntitlementOptions = {}) {
  const bad = (reason: EntitlementVerificationReason) => ({ valid: false as const, reason });
  if (!raw || typeof raw !== 'object') return bad('malformed-document');
  const d = raw as EntitlementDocument;
  if (d.schema !== 'member-entitlements@1' || typeof d.keyId !== 'string' || !d.keyId || typeof d.memberFingerprint !== 'string' || !d.memberFingerprint || typeof d.plan !== 'string' || !d.plan || !d.entitlements || typeof d.entitlements !== 'object' || Array.isArray(d.entitlements) || typeof d.sig !== 'string' || !d.sig) return bad('malformed-document');
  const times = [d.issuedAt, d.refreshAfter, d.expiresAt].map(t => typeof t === 'string' ? Date.parse(t) : NaN);
  if (times.some(t => !Number.isFinite(t)) || times[0]! > times[1]! || times[1]! > times[2]!) return bad('malformed-document');
  if (options.memberFingerprint !== undefined && d.memberFingerprint !== options.memberFingerprint) return bad('wrong-member');
  if (!Object.hasOwn(publicKeys, d.keyId)) return bad('unknown-key');
  try {
    const key = createPublicKey(publicKeys[d.keyId]!);
    if (key.asymmetricKeyType !== 'ed25519' || !verify(null, Buffer.from(canonicalEntitlementPayload(d)), key, Buffer.from(d.sig, 'base64'))) return bad('invalid-signature');
  } catch { return bad('invalid-signature'); }
  const now = (options.now ?? Date.now)();
  // The server signs with its own «now»: a clock that runs a little behind is ordinary, not an attack.
  if (times[0]! > now + memberDevicePolicy.clockSkewMs) return bad('future-document');
  if (now >= times[2]!) return bad('expired-document');
  return { valid: true as const, reason: 'ok' as const, document: d };
}
export interface ReadVerifiedEntitlementOptions {
  publicKeys?: Readonly<Record<string, string>>;
  memberFingerprint?: string;
  now?: () => number;
}
/** Reads and verifies the locally persisted signed entitlement document; plain unsigned tier files are never trusted. */
export function readVerifiedEntitlementDocument(ledgerPath = defaultMemberTierLedgerPath(), options: ReadVerifiedEntitlementOptions = {}): EntitlementDocument | null {
  const publicKeys = options.publicKeys ?? memberDevicePolicy.publicKeys;
  for (const candidate of [`${ledgerPath}.verified`, ledgerPath]) {
    try {
      const parsed = JSON.parse(readFileSync(candidate, 'utf8'));
      const checked = verifyEntitlementDocument(parsed, publicKeys, { memberFingerprint: options.memberFingerprint, now: options.now });
      if (checked.valid) return checked.document;
    } catch { /* Missing or unreadable file. */ }
  }
  return null;
}
function writeAtomic(path: string, value: unknown) {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const temp = `${path}.${randomUUID()}.tmp`;
  try { writeFileSync(temp, JSON.stringify(value) + '\n', { mode: 0o600, flag: 'wx' }); renameSync(temp, path); }
  finally { rmSync(temp, { force: true }); }
}
export function writeMemberTierAtomic(path: string, tier: string) { writeAtomic(path, { tier }); }
export interface EntitlementSyncOptions {
  fetchEntitlements: () => unknown | Promise<unknown>;
  memberFingerprint: string;
  publicKeys?: Readonly<Record<string, string>>;
  now?: () => number;
  ledgerPath?: string;
}
/** Persistent signed evidence is reverified on every read; a plain local tier file is never trusted. */
export async function syncMemberEntitlements(options: EntitlementSyncOptions) {
  const ledgerPath = options.ledgerPath ?? defaultMemberTierLedgerPath();
  const evidencePath = `${ledgerPath}.verified`;
  const publicKeys = options.publicKeys ?? memberDevicePolicy.publicKeys;
  let raw: unknown;
  let reason: EntitlementVerificationReason | 'network-error' | 'older-document' = 'ok';
  try { raw = await options.fetchEntitlements(); } catch { reason = 'network-error'; }
  // Read after the fetch: another refresh or signout may have completed while awaiting HTTP.
  let previous: EntitlementDocument | undefined;
  try {
    const checked = verifyEntitlementDocument(JSON.parse(readFileSync(evidencePath, 'utf8')), publicKeys, options);
    if (checked.valid) previous = checked.document;
  } catch { /* No verified evidence yet. */ }
  let document = previous;
  let updated = false;
  if (reason === 'ok') {
    const checked = verifyEntitlementDocument(raw, publicKeys, options);
    reason = checked.reason;
    if (checked.valid) {
      if (!previous || Date.parse(checked.document.issuedAt) > Date.parse(previous.issuedAt)) {
        document = checked.document; writeAtomic(evidencePath, document); updated = true;
      } else reason = 'older-document';
    }
  }
  if (document) writeMemberTierAtomic(ledgerPath, document.plan);
  else rmSync(ledgerPath, { force: true });
  return { ok: reason === 'ok', tier: document?.plan ?? 'free', source: updated ? 'synced' : document ? 'last-verified' : 'unverified',
    locked: false as const, fileWritten: updated, ledgerPath, reason, document,
    asOf: document?.issuedAt, message: reason === 'network-error' ? '서버에 연결하지 못했습니다.'
      : reason === 'future-document' ? '이 컴퓨터의 시계가 늦습니다. 날짜와 시간을 맞춘 뒤 다시 해 주세요.' : undefined };
}
export function clearMemberEntitlements(ledgerPath = defaultMemberTierLedgerPath()) {
  rmSync(`${ledgerPath}.verified`, { force: true });
  rmSync(ledgerPath, { force: true });
}
