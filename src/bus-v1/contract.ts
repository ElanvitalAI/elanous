/**
 * BUS-PUBLIC-CONTRACT (`bus/v1`, 0.4.6 · P1) — unified context-bus public contract.
 *
 * Merges Topology RFC §8 speech events (`request`, `response`, `handoff`, `objection`, `escalation`)
 * and `eln bus` (`BUS_TYPES`: `ceo-request`, `decision`, `commitment`, `status`, `handoff`,
 * `opinion`, `consult`) into one canonical vocabulary plus namespaced extensions (`x-<ns>.<kind>`).
 *
 * Enforces:
 * - Pointer-only `bus/v1` envelope (`schemas/bus-v1.json`) — no raw inline bodies/blobs.
 * - Authenticated host-issued principal-to-loop HMAC grant binding (`HostGrantAuthority`) with
 *   revocation & expiry checks (fail-closed; caller-supplied `fromRole` is never trusted alone).
 * - Profile-based write allowlist (`graphs/policies/bus-v1-permissions.yaml`): only `coordinator`
 *   and `super` may write `decision` and `commitment`.
 * - Host-owned extension namespace grants for `x-<ns>.<kind>`.
 */
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { BUS_TYPES, type BusType } from '../op-context-bus/bus.js';

export const BUS_V1_SCHEMA_VERSION = 'bus/v1' as const;

/** Topology RFC §8 speech-event kinds. */
export const RFC_SPEECH_KINDS = ['request', 'response', 'handoff', 'objection', 'escalation'] as const;
export type RfcSpeechKind = (typeof RFC_SPEECH_KINDS)[number];

/** `eln bus` core kinds (`src/op-context-bus/bus.ts`). */
export const ELN_BUS_KINDS = BUS_TYPES;
export type ElnBusKind = BusType;

/** Unified canonical `bus/v1` core vocabulary (11 unique kinds = RFC §8 ∪ BUS_TYPES). */
export const BUS_V1_CORE_KINDS = [
  'ceo-request',
  'decision',
  'commitment',
  'status',
  'handoff',
  'opinion',
  'consult',
  'request',
  'response',
  'objection',
  'escalation',
] as const;
export type BusV1CoreKind = (typeof BUS_V1_CORE_KINDS)[number];
export type BusV1ExtensionKind = `x-${string}.${string}`;
export type BusV1Kind = BusV1CoreKind | BusV1ExtensionKind;

export const BUS_V1_PROFILES = ['super', 'coordinator', 'supervisor', 'worker', 'third-party', 'readonly'] as const;
export type BusV1Profile = (typeof BUS_V1_PROFILES)[number];

export interface BusV1ScopeRef {
  readonly lifeId?: string;
  readonly runId?: string;
  readonly cellId?: string;
  readonly graphRunId?: string;
}

export interface BusV1Envelope {
  readonly schemaVersion: typeof BUS_V1_SCHEMA_VERSION;
  readonly eventId: string;
  readonly kind: BusV1Kind;
  readonly fromRole: string;
  readonly toRole: string;
  readonly space: string;
  readonly scopeRef: BusV1ScopeRef;
  readonly correlationId: string;
  readonly reply_to?: string;
  readonly origin_key: string;
  readonly generation: number;
  readonly deadline?: string;
  readonly evidenceRefs: readonly string[];
  readonly boardRef?: string;
  readonly decisionRef?: string;
  readonly at: string;
}

export interface BusV1ProfileRule {
  readonly allowExtensions: 'any' | 'granted' | 'none';
  readonly writes: readonly BusV1CoreKind[];
}

export interface BusV1PermissionsPolicy {
  readonly version: number;
  readonly schemaVersion: typeof BUS_V1_SCHEMA_VERSION;
  readonly reservedNamespaces: readonly string[];
  readonly profiles: Readonly<Record<BusV1Profile, BusV1ProfileRule>>;
}

export interface PrincipalGrantPayload {
  readonly grantId: string;
  readonly principalId: string;
  readonly boundRole: string;
  readonly profile: BusV1Profile;
  readonly allowedSpaces: readonly string[];
  readonly allowedNamespaces: readonly string[];
  readonly declaredWrites: readonly string[];
  readonly issuedAt: string;
  readonly expiresAt: string;
}

export interface SignedPrincipalGrant extends PrincipalGrantPayload {
  readonly signature: string;
}

export type ValidationResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly errors: readonly string[] };

export type BusV1AuthFailureCode =
  | 'invalid-envelope'
  | 'missing-grant'
  | 'invalid-grant-signature'
  | 'grant-revoked'
  | 'grant-expired'
  | 'role-binding-mismatch'
  | 'space-not-granted'
  | 'profile-write-forbidden'
  | 'namespace-not-granted'
  | 'undeclared-manifest-write';

export type BusV1WriteDecision =
  | { readonly ok: true; readonly principalId: string; readonly profile: BusV1Profile; readonly grantId: string }
  | { readonly ok: false; readonly code: BusV1AuthFailureCode; readonly reason: string; readonly details?: readonly string[] };

const CORE_KIND_SET: ReadonlySet<string> = new Set(BUS_V1_CORE_KINDS);
const EXTENSION_KIND_RE = /^x-([a-z0-9][a-z0-9-]*)\.([a-z0-9][a-z0-9._-]*)$/u;
const ROLE_ADDR_RE = /^loop:[a-z0-9][a-z0-9._-]*$/u;
const TO_ROLE_RE = /^(?:loop:[a-z0-9][a-z0-9._-]*|space:[A-Z0-9][A-Z0-9_-]*|broadcast)$/u;
const SPACE_RE = /^[A-Z0-9][A-Z0-9_-]{0,63}$/u;
const EVENT_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9._:-]{2,127}$/u;
const POINTER_REF_RE = /^[a-z][a-z0-9+.-]*:[^\s]+$/u;
const BOARD_REF_RE = /^board:[^\s]+$/u;
const DECISION_REF_RE = /^decision:[^\s]+$/u;

const ALLOWED_ENVELOPE_KEYS: ReadonlySet<string> = new Set([
  'schemaVersion',
  'eventId',
  'kind',
  'fromRole',
  'toRole',
  'space',
  'scopeRef',
  'correlationId',
  'reply_to',
  'origin_key',
  'generation',
  'deadline',
  'evidenceRefs',
  'boardRef',
  'decisionRef',
  'at',
]);

const ALLOWED_SCOPE_KEYS: ReadonlySet<string> = new Set(['lifeId', 'runId', 'cellId', 'graphRunId']);
const REPO_ROOT = resolve(import.meta.dir, '..', '..');

export function isBusV1CoreKind(value: string): value is BusV1CoreKind {
  return CORE_KIND_SET.has(value);
}

export function parseExtensionKind(value: string): { namespace: string; name: string } | null {
  const m = EXTENSION_KIND_RE.exec(value);
  if (!m) return null;
  return { namespace: m[1]!, name: m[2]! };
}

export function isValidBusV1Kind(value: string): value is BusV1Kind {
  return isBusV1CoreKind(value) || parseExtensionKind(value) !== null;
}

export function isValidRoleAddress(value: string): boolean {
  return ROLE_ADDR_RE.test(value);
}

/** Lower a `bus/v1` kind onto the legacy `op-context-bus` `BusType` vocabulary for storage interop. */
export function lowerBusV1KindToBusType(kind: BusV1Kind): BusType {
  if (kind === 'ceo-request' || kind === 'decision' || kind === 'commitment' || kind === 'status'
    || kind === 'handoff' || kind === 'opinion' || kind === 'consult') {
    return kind;
  }
  if (kind === 'request' || kind === 'escalation') return 'consult';
  if (kind === 'response') return 'status';
  if (kind === 'objection') return 'opinion';
  return 'status';
}

function isIsoDateTime(value: unknown): value is string {
  return typeof value === 'string' && value.includes('T') && Number.isFinite(Date.parse(value));
}

/** Validate a `bus/v1` envelope strictly against `schemas/bus-v1.json` (pointer-only, zero extra fields). */
export function validateBusV1Envelope(raw: unknown): ValidationResult<BusV1Envelope> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, errors: ['envelope must be a plain object'] };
  }
  const obj = raw as Record<string, unknown>;
  const errors: string[] = [];

  for (const key of Object.keys(obj)) {
    if (!ALLOWED_ENVELOPE_KEYS.has(key)) {
      errors.push(`pointer-only violation: unexpected envelope field "${key}"`);
    }
  }
  if (obj.schemaVersion !== BUS_V1_SCHEMA_VERSION) errors.push(`schemaVersion must be "${BUS_V1_SCHEMA_VERSION}"`);
  if (typeof obj.eventId !== 'string' || !EVENT_ID_RE.test(obj.eventId)) errors.push('eventId must match identifier pattern');
  if (typeof obj.kind !== 'string' || !isValidBusV1Kind(obj.kind)) errors.push(`invalid bus/v1 kind "${String(obj.kind)}"`);
  if (typeof obj.fromRole !== 'string' || !ROLE_ADDR_RE.test(obj.fromRole)) errors.push('fromRole must be a role address (loop:<role>)');
  if (typeof obj.toRole !== 'string' || !TO_ROLE_RE.test(obj.toRole)) errors.push('toRole must be loop:<role>, space:<SPACE>, or broadcast');
  if (typeof obj.space !== 'string' || !SPACE_RE.test(obj.space)) errors.push('space must match [A-Z0-9][A-Z0-9_-]*');
  if (typeof obj.correlationId !== 'string' || obj.correlationId.trim().length === 0) errors.push('correlationId must be a non-empty string');
  if (typeof obj.origin_key !== 'string' || obj.origin_key.trim().length === 0) errors.push('origin_key must be a non-empty string');
  if (typeof obj.generation !== 'number' || !Number.isInteger(obj.generation) || obj.generation < 0) errors.push('generation must be a non-negative integer');
  if (!isIsoDateTime(obj.at)) errors.push('at must be a valid ISO-8601 date-time');

  if (obj.reply_to !== undefined && (typeof obj.reply_to !== 'string' || !EVENT_ID_RE.test(obj.reply_to))) {
    errors.push('reply_to must be a valid eventId pointer');
  }
  if (obj.deadline !== undefined && !isIsoDateTime(obj.deadline)) {
    errors.push('deadline must be a valid ISO-8601 date-time');
  }
  if (obj.boardRef !== undefined && (typeof obj.boardRef !== 'string' || !BOARD_REF_RE.test(obj.boardRef))) {
    errors.push('boardRef must be a board:<id> pointer');
  }
  if (obj.decisionRef !== undefined && (typeof obj.decisionRef !== 'string' || !DECISION_REF_RE.test(obj.decisionRef))) {
    errors.push('decisionRef must be a decision:<id> pointer');
  }

  if (!obj.scopeRef || typeof obj.scopeRef !== 'object' || Array.isArray(obj.scopeRef)) {
    errors.push('scopeRef must be an object');
  } else {
    const scope = obj.scopeRef as Record<string, unknown>;
    for (const [k, v] of Object.entries(scope)) {
      if (!ALLOWED_SCOPE_KEYS.has(k)) errors.push(`unexpected scopeRef field "${k}"`);
      else if (v !== undefined && (typeof v !== 'string' || v.trim().length === 0)) errors.push(`scopeRef.${k} must be a non-empty string`);
    }
  }

  if (!Array.isArray(obj.evidenceRefs)) {
    errors.push('evidenceRefs must be an array of <scheme>:<id> pointers');
  } else {
    for (let i = 0; i < obj.evidenceRefs.length; i++) {
      const ref = obj.evidenceRefs[i];
      if (typeof ref !== 'string' || !POINTER_REF_RE.test(ref)) {
        errors.push(`pointer-only violation: evidenceRefs[${i}] must be a <scheme>:<id> pointer`);
      }
    }
  }

  if (errors.length > 0) return { ok: false, errors };
  return { ok: true, value: obj as unknown as BusV1Envelope };
}

/** Load and validate the `bus/v1` permissions policy YAML SSOT (fail-closed). */
export function loadBusV1PermissionsPolicy(
  policyPath: string = join(REPO_ROOT, 'graphs', 'policies', 'bus-v1-permissions.yaml'),
): BusV1PermissionsPolicy {
  const raw = parseYaml(readFileSync(policyPath, 'utf8')) as Record<string, unknown> | null;
  if (!raw || typeof raw !== 'object') throw new Error(`malformed bus-v1 permissions YAML: ${policyPath}`);
  if (raw.schema_version !== BUS_V1_SCHEMA_VERSION) throw new Error(`unexpected schema_version in ${policyPath}`);
  const reserved = Array.isArray(raw.reserved_namespaces) ? raw.reserved_namespaces.map(String) : [];
  const rawProfiles = raw.profiles as Record<string, unknown> | undefined;
  if (!rawProfiles || typeof rawProfiles !== 'object') throw new Error(`missing profiles in ${policyPath}`);

  const profiles = {} as Record<BusV1Profile, BusV1ProfileRule>;
  for (const profile of BUS_V1_PROFILES) {
    const entry = rawProfiles[profile] as Record<string, unknown> | undefined;
    if (!entry || typeof entry !== 'object') throw new Error(`missing profile "${profile}" in ${policyPath}`);
    const allowExt = entry.allow_extensions;
    if (allowExt !== 'any' && allowExt !== 'granted' && allowExt !== 'none') {
      throw new Error(`invalid allow_extensions for profile "${profile}"`);
    }
    const writesRaw = entry.writes;
    if (!Array.isArray(writesRaw)) throw new Error(`missing writes list for profile "${profile}"`);
    const writes: BusV1CoreKind[] = [];
    for (const w of writesRaw) {
      if (typeof w !== 'string' || !isBusV1CoreKind(w)) {
        throw new Error(`unknown core kind "${String(w)}" in profile "${profile}"`);
      }
      writes.push(w);
    }
    // Invariant: decision and commitment may ONLY belong to coordinator or super.
    if (profile !== 'coordinator' && profile !== 'super' && (writes.includes('decision') || writes.includes('commitment'))) {
      throw new Error(`security invariant violated: profile "${profile}" cannot write decision/commitment`);
    }
    profiles[profile] = { allowExtensions: allowExt, writes };
  }

  return {
    version: Number(raw.version ?? 1),
    schemaVersion: BUS_V1_SCHEMA_VERSION,
    reservedNamespaces: reserved,
    profiles,
  };
}

/** Load the canonical `schemas/bus-v1.json` document from disk. */
export function loadBusV1Schema(
  schemaPath: string = join(REPO_ROOT, 'schemas', 'bus-v1.json'),
): Record<string, unknown> {
  const parsed = JSON.parse(readFileSync(schemaPath, 'utf8')) as Record<string, unknown>;
  if (!parsed || typeof parsed !== 'object') throw new Error(`invalid JSON schema at ${schemaPath}`);
  return parsed;
}

function canonicalGrantBytes(payload: PrincipalGrantPayload): string {
  return JSON.stringify({
    grantId: payload.grantId,
    principalId: payload.principalId,
    boundRole: payload.boundRole,
    profile: payload.profile,
    allowedSpaces: [...payload.allowedSpaces].sort(),
    allowedNamespaces: [...payload.allowedNamespaces].sort(),
    declaredWrites: [...payload.declaredWrites].sort(),
    issuedAt: payload.issuedAt,
    expiresAt: payload.expiresAt,
  });
}

/**
 * Host-owned principal-to-loop grant authority (TC #216640).
 * Binds an authenticated principal to a specific `loop:<role>`, permission profile,
 * allowed spaces, and owned extension namespaces, with HMAC-SHA256 verification and revocation.
 */
export class HostGrantAuthority {
  private readonly secret: Buffer;
  private readonly revoked = new Set<string>();
  private readonly issued = new Map<string, SignedPrincipalGrant>();

  constructor(secret: Buffer | string = randomBytes(32)) { // Source: #41295 256-bit HMAC key for host grant authority.
    this.secret = typeof secret === 'string' ? Buffer.from(secret, 'utf8') : secret;
  }

  issueGrant(payload: PrincipalGrantPayload, policy: BusV1PermissionsPolicy): SignedPrincipalGrant {
    if (!isValidRoleAddress(payload.boundRole)) {
      throw new Error(`grant boundRole must be loop:<role>, got "${payload.boundRole}"`);
    }
    if (payload.profile === 'third-party') {
      for (const ns of payload.allowedNamespaces) {
        if (policy.reservedNamespaces.includes(ns)) {
          throw new Error(`third-party grant cannot claim reserved namespace "${ns}"`);
        }
      }
    }
    const sig = createHmac('sha256', this.secret).update(canonicalGrantBytes(payload), 'utf8').digest('hex');
    const signed: SignedPrincipalGrant = { ...payload, signature: sig };
    this.issued.set(signed.grantId, signed);
    return signed;
  }

  revokeGrant(grantId: string): void {
    this.revoked.add(grantId);
  }

  isRevoked(grantId: string): boolean {
    return this.revoked.has(grantId);
  }

  verifyGrant(grant: SignedPrincipalGrant, nowMs: number): { ok: true } | { ok: false; code: 'invalid-grant-signature' | 'grant-revoked' | 'grant-expired'; reason: string } {
    const { signature, ...payload } = grant;
    if (typeof signature !== 'string' || !/^[0-9a-f]{64}$/u.test(signature)) {
      return { ok: false, code: 'invalid-grant-signature', reason: 'malformed grant signature' };
    }
    const expected = createHmac('sha256', this.secret).update(canonicalGrantBytes(payload), 'utf8').digest('hex');
    const actualBuf = Buffer.from(signature, 'hex');
    const expectedBuf = Buffer.from(expected, 'hex');
    if (actualBuf.length !== expectedBuf.length || !timingSafeEqual(actualBuf, expectedBuf)) {
      return { ok: false, code: 'invalid-grant-signature', reason: 'HMAC signature verification failed' };
    }
    if (this.revoked.has(grant.grantId)) {
      return { ok: false, code: 'grant-revoked', reason: `grant "${grant.grantId}" has been revoked by host` };
    }
    const expMs = Date.parse(grant.expiresAt);
    if (!Number.isFinite(expMs) || nowMs >= expMs) {
      return { ok: false, code: 'grant-expired', reason: `grant "${grant.grantId}" expired at ${grant.expiresAt}` };
    }
    return { ok: true };
  }
}

/**
 * Fail-closed authorization gate for every `bus/v1` write.
 * Verifies schema, cryptographic principal-to-loop grant, revocation/expiry, space scope,
 * profile write allowlist, extension namespace ownership, and manifest write declaration.
 */
export function authorizeBusV1Write(
  rawEnvelope: unknown,
  grant: SignedPrincipalGrant | null | undefined,
  authority: HostGrantAuthority,
  policy: BusV1PermissionsPolicy,
  nowMs: number = Date.now(),
): BusV1WriteDecision {
  const validated = validateBusV1Envelope(rawEnvelope);
  if (!validated.ok) {
    return { ok: false, code: 'invalid-envelope', reason: 'bus/v1 envelope schema validation failed', details: validated.errors };
  }
  if (!grant) {
    return { ok: false, code: 'missing-grant', reason: 'authenticated host principal grant is required' };
  }
  const verified = authority.verifyGrant(grant, nowMs);
  if (!verified.ok) return verified;

  const env = validated.value;
  if (env.fromRole !== grant.boundRole) {
    return {
      ok: false,
      code: 'role-binding-mismatch',
      reason: `fromRole "${env.fromRole}" does not match authenticated boundRole "${grant.boundRole}"`,
    };
  }
  if (!grant.allowedSpaces.includes(env.space) && !grant.allowedSpaces.includes('*')) {
    return {
      ok: false,
      code: 'space-not-granted',
      reason: `space "${env.space}" is not granted to principal "${grant.principalId}"`,
    };
  }

  const profileRule = policy.profiles[grant.profile];
  const ext = parseExtensionKind(env.kind);
  if (ext) {
    if (profileRule.allowExtensions === 'none') {
      return { ok: false, code: 'profile-write-forbidden', reason: `profile "${grant.profile}" cannot write extension kinds` };
    }
    if (profileRule.allowExtensions === 'granted') {
      if (policy.reservedNamespaces.includes(ext.namespace) || !grant.allowedNamespaces.includes(ext.namespace)) {
        return {
          ok: false,
          code: 'namespace-not-granted',
          reason: `extension namespace "${ext.namespace}" is not granted to principal "${grant.principalId}"`,
        };
      }
    }
  } else if (!isBusV1CoreKind(env.kind) || !profileRule.writes.includes(env.kind)) {
    return {
      ok: false,
      code: 'profile-write-forbidden',
      reason: `profile "${grant.profile}" is forbidden from writing kind "${env.kind}"`,
    };
  }

  // Enforce declared manifest write scope (exact kind or x-<ns>.* wildcard).
  const declaredOk = grant.declaredWrites.includes(env.kind)
    || (ext !== null && grant.declaredWrites.includes(`x-${ext.namespace}.*`));
  if (!declaredOk) {
    return {
      ok: false,
      code: 'undeclared-manifest-write',
      reason: `kind "${env.kind}" is not declared in manifest bus.writes for "${grant.boundRole}"`,
    };
  }

  return { ok: true, principalId: grant.principalId, profile: grant.profile, grantId: grant.grantId };
}
