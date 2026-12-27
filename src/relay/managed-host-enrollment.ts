import { enrollmentPolicy } from './enrollment-policy.js';
import { createPublicKey, verify } from "node:crypto";
import type { PublicDispatchRoute } from "./public-dispatch.js";

const ED25519_SPKI_PREFIX = Buffer.from("302a300506032b6570032100", "hex");
const HEX_SERVER_ID = /^[a-f0-9]{64}$/;
const OWNER_MEMBER_ID = /^[A-Za-z0-9_-]{1,128}$/;
const ISSUER_ID = /^[A-Za-z0-9._-]{1,64}$/;
const ENROLL_NONCE = /^[A-Za-z0-9_-]{16,128}$/;
const BASE64URL_PUBKEY = /^[A-Za-z0-9_-]{43}$/;
const BASE64URL_SIG = /^[A-Za-z0-9_-]{86}$/;
const RESERVED_APP_LABELS = new Set([
  "www",
  "docs",
  "api",
  "admin",
  "relay",
  "mail",
]);

export type ManagedHostEnrollmentErrorCode =
  | "invalid-request"
  | "unknown-issuer"
  | "invalid-issuer-signature"
  | "invalid-host-key-proof"
  | "invalid-slot"
  | "attestation-expired"
  | "attestation-not-yet-valid"
  | "attestation-ttl-exceeded"
  | "nonce-replayed"
  | "host-key-conflict"
  | "owner-conflict"
  | "route-slot-conflict";

export interface ManagedHostRouteAttestationPayload {
  readonly schema: "elanous-relay-host-enroll/v1";
  readonly issuerId: string;
  readonly serverId: string;
  readonly hostSigningPublicKey: string;
  readonly ownerMemberId: string;
  readonly user: string;
  readonly app: string;
  readonly takeover?: boolean;
  readonly nonce: string;
  readonly issuedAt: string;
  readonly expiresAt: string;
}

export interface ManagedHostEnrollmentRequest {
  readonly attestation: ManagedHostRouteAttestationPayload;
  readonly issuerSignature: string;
  readonly hostKeyProof: string;
}

export interface ManagedHostEnrollmentConfig {
  /** Operator-pinned Ed25519 issuer public keys (raw 32-byte base64url), indexed by issuerId. */
  readonly issuerPublicKeys: ReadonlyMap<string, string>;
  /** Maximum lifetime allowed on an issuer route attestation (milliseconds). */
  readonly maxAttestationTtlMs?: number;
  /** Maximum allowed forward clock skew on issuedAt (milliseconds). */
  readonly clockSkewMs?: number;
  /** Optional deterministic clock for testing expiry and replay pruning. */
  readonly now?: () => number;
}

export interface EnrolledManagedHostRecord {
  readonly serverId: string;
  readonly hostSigningPublicKey: string;
  readonly ownerMemberId: string;
  readonly user: string;
  readonly issuerId: string;
  readonly expiresAtMs: number;
  readonly apps: ReadonlyMap<string, number>;
}

export type ManagedHostEnrollmentOutcome =
  | {
      readonly ok: true;
      readonly serverId: string;
      readonly ownerMemberId: string;
      readonly user: string;
      readonly app: string;
      readonly expiresAt: string;
      readonly expiresAtMs: number;
    }
  | {
      readonly ok: false;
      readonly code: ManagedHostEnrollmentErrorCode;
      readonly status: number;
      readonly reason: string;
    };

export interface StaticRelayEnrollmentView {
  readonly trustedHostKeys: ReadonlyMap<string, string>;
  readonly hostOwnerMemberIds?: ReadonlyMap<string, string>;
  readonly memberServiceServerIds?: ReadonlySet<string>;
  readonly publicRoutes?: ReadonlyMap<string, PublicDispatchRoute>;
  readonly publicUserId?: string;
  readonly publicServerId?: string;
}

function decodeEd25519PublicKey(value: string): Buffer | undefined {
  if (!BASE64URL_PUBKEY.test(value)) return undefined;
  const decoded = Buffer.from(value, "base64url");
  return decoded.length === 32 && decoded.toString("base64url") === value
    ? decoded
    : undefined;
}

function decodeEd25519Signature(value: string): Buffer | undefined {
  if (!BASE64URL_SIG.test(value)) return undefined;
  const decoded = Buffer.from(value, "base64url");
  return decoded.length === 64 && decoded.toString("base64url") === value
    ? decoded
    : undefined;
}

function verifyEd25519(
  rawPublicKey: Buffer,
  message: Uint8Array,
  signature: Buffer,
): boolean {
  try {
    return verify(
      null,
      message,
      createPublicKey({
        key: Buffer.concat([ED25519_SPKI_PREFIX, rawPublicKey]),
        format: "der",
        type: "spki",
      }),
      signature,
    );
  } catch {
    return false;
  }
}

function validLabel(part: string, minLen: number, maxLen: number): boolean {
  return (
    part.length >= minLen &&
    part.length <= maxLen &&
    !part.includes("--") &&
    /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(part)
  );
}

function validPublicAppSlot(user: string, app: string): boolean {
  return (
    validLabel(user, 3, 20) &&
    (app === "" || validLabel(app, 1, 24)) &&
    !/-pr\d+$/.test(app) &&
    !RESERVED_APP_LABELS.has(app) &&
    !RESERVED_APP_LABELS.has(user)
  );
}

/** Domain-separated bytes signed by the pinned issuer for route attestation. */
export function managedHostAttestationMessage(
  payload: ManagedHostRouteAttestationPayload,
): Uint8Array {
  const canonical = JSON.stringify({
    ...(payload.takeover === undefined ? {} : { takeover: payload.takeover }),
    app: payload.app,
    expiresAt: payload.expiresAt,
    hostSigningPublicKey: payload.hostSigningPublicKey,
    issuedAt: payload.issuedAt,
    issuerId: payload.issuerId,
    nonce: payload.nonce,
    ownerMemberId: payload.ownerMemberId,
    schema: payload.schema,
    serverId: payload.serverId,
    user: payload.user,
  });
  return Buffer.from(
    `elanous-relay-host-enroll-v1:attest:${canonical}`,
    "utf8",
  );
}

/** Domain-separated bytes signed by the host Ed25519 key to prove key ownership. */
export function managedHostKeyProofMessage(
  payload: ManagedHostRouteAttestationPayload,
): Uint8Array {
  return Buffer.from(
    [
      "elanous-relay-host-enroll-v1:key-proof",
      payload.issuerId,
      payload.serverId,
      payload.hostSigningPublicKey,
      payload.ownerMemberId,
      payload.user,
      payload.app,
      payload.nonce,
      payload.expiresAt,
      ...(payload.takeover === undefined ? [] : [String(payload.takeover)]),
    ].join(":"),
    "utf8",
  );
}

function reject(
  code: ManagedHostEnrollmentErrorCode,
  status: number,
  reason: string,
): ManagedHostEnrollmentOutcome {
  return { ok: false, code, status, reason };
}

function parseEnrollmentRequest(
  raw: unknown,
): ManagedHostEnrollmentRequest | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const obj = raw as Record<string, unknown>;
  if (
    Object.keys(obj).sort().join() !==
    "attestation,hostKeyProof,issuerSignature"
  ) {
    return undefined;
  }
  if (
    typeof obj.issuerSignature !== "string" ||
    typeof obj.hostKeyProof !== "string"
  ) {
    return undefined;
  }
  const att = obj.attestation;
  if (!att || typeof att !== "object" || Array.isArray(att)) return undefined;
  const row = att as Record<string, unknown>;
  if (
    Object.keys(row).filter(key => key !== 'takeover').sort().join() !==
    "app,expiresAt,hostSigningPublicKey,issuedAt,issuerId,nonce,ownerMemberId,schema,serverId,user"
  ) {
    return undefined;
  }
  if (
    (row.takeover !== undefined && typeof row.takeover !== 'boolean') ||
    row.schema !== "elanous-relay-host-enroll/v1" ||
    typeof row.issuerId !== "string" ||
    typeof row.serverId !== "string" ||
    typeof row.hostSigningPublicKey !== "string" ||
    typeof row.ownerMemberId !== "string" ||
    typeof row.user !== "string" ||
    typeof row.app !== "string" ||
    typeof row.nonce !== "string" ||
    typeof row.issuedAt !== "string" ||
    typeof row.expiresAt !== "string"
  ) {
    return undefined;
  }
  return {
    attestation: row as unknown as ManagedHostRouteAttestationPayload,
    issuerSignature: obj.issuerSignature,
    hostKeyProof: obj.hostKeyProof,
  };
}

interface MutableEnrolledHost {
  issuedAtMs: number;
  readonly serverId: string;
  readonly hostSigningPublicKey: string;
  readonly ownerMemberId: string;
  readonly user: string;
  readonly issuerId: string;
  expiresAtMs: number;
  readonly apps: Map<string, number>;
}

/**
 * In-memory registry of issuer-attested managed hosts and route slots.
 * Enforces pinned issuer signatures, host key ownership proofs, owner<->app slot
 * binding, single-use nonces, strict expiry, and fail-closed conflict refusal.
 */
export class ManagedHostEnrollmentRegistry {
  private readonly issuerKeys = new Map<string, Buffer>();
  private readonly maxTtlMs: number;
  private readonly clockSkewMs: number;
  private readonly nowFn: () => number;
  private readonly hosts = new Map<string, MutableEnrolledHost>();
  private readonly userToServer = new Map<string, string>();
  private readonly usedNonces = new Map<string, number>();
  private readonly accepted = new Map<string, { fingerprint: string; outcome: ManagedHostEnrollmentOutcome }>();
  private readonly revoked = new Map<string, { before: number; until: number }>();

  constructor(config: ManagedHostEnrollmentConfig) {
    if (!config.issuerPublicKeys.size) {
      throw new Error("managed host enrollment requires at least one issuer key");
    }
    for (const [issuerId, encodedKey] of config.issuerPublicKeys) {
      const decoded = decodeEd25519PublicKey(encodedKey);
      if (!ISSUER_ID.test(issuerId) || !decoded) {
        throw new Error("invalid managed host enrollment issuer key");
      }
      this.issuerKeys.set(issuerId, decoded);
    }
    const defaultTtlMs = enrollmentPolicy.maxAttestationTtlMs;
    const defaultSkewMs = enrollmentPolicy.clockSkewMs;
    const maxTtl = config.maxAttestationTtlMs ?? defaultTtlMs;
    const skew = config.clockSkewMs ?? defaultSkewMs;
    if (!Number.isSafeInteger(maxTtl) || maxTtl <= 0) {
      throw new Error("invalid managed host enrollment maxAttestationTtlMs");
    }
    if (!Number.isSafeInteger(skew) || skew < 0) {
      throw new Error("invalid managed host enrollment clockSkewMs");
    }
    this.maxTtlMs = maxTtl;
    this.clockSkewMs = skew;
    this.nowFn = config.now ?? Date.now;
  }

  now(): number {
    return this.nowFn();
  }

  /** Prune expired app slots, hosts, and expired nonces so active lookups are always fresh. */
  pruneExpired(now = this.nowFn()): string[] {
    for (const [nonce, expiresAt] of this.usedNonces) {
      if (expiresAt <= now) { this.usedNonces.delete(nonce); this.accepted.delete(nonce); }
    }
    for (const [key, value] of this.revoked) if (value.until <= now) this.revoked.delete(key);
    const expiredServers: string[] = [];
    for (const [serverId, host] of this.hosts) {
      for (const [app, appExp] of host.apps) {
        if (appExp <= now) host.apps.delete(app);
      }
      if (host.expiresAtMs <= now || host.apps.size === 0) {
        this.hosts.delete(serverId);
        if (this.userToServer.get(host.user) === serverId) {
          this.userToServer.delete(host.user);
        }
        expiredServers.push(serverId);
      }
    }
    return expiredServers;
  }

  /** Reconcile enrolled hosts after a static policy reload; returns evicted serverIds. */
  reconcileWithStaticPolicy(view: StaticRelayEnrollmentView): string[] {
    const evicted: string[] = [];
    for (const [serverId, host] of this.hosts) {
      const staticKey = view.trustedHostKeys.get(serverId);
      const staticOwner = view.hostOwnerMemberIds?.get(serverId);
      const staticRoute = view.publicRoutes?.get(host.user);
      const conflict =
        view.memberServiceServerIds?.has(serverId) === true ||
        (staticKey !== undefined && staticKey !== host.hostSigningPublicKey) ||
        (staticOwner !== undefined && staticOwner !== host.ownerMemberId) ||
        (staticRoute !== undefined &&
          (staticRoute.serverId !== serverId ||
            staticRoute.ownerMemberId !== host.ownerMemberId)) ||
        (view.publicUserId === host.user &&
          view.publicServerId !== undefined &&
          view.publicServerId !== serverId);
      if (conflict) {
        this.hosts.delete(serverId);
        if (this.userToServer.get(host.user) === serverId) {
          this.userToServer.delete(host.user);
        }
        evicted.push(serverId);
      }
    }
    return evicted;
  }

  enroll(
    raw: unknown,
    staticView: StaticRelayEnrollmentView,
  ): ManagedHostEnrollmentOutcome {
    const now = this.nowFn();
    this.pruneExpired(now);

    const request = parseEnrollmentRequest(raw);
    if (!request) {
      return reject("invalid-request", 400, "malformed enrollment request");
    }
    const { attestation, issuerSignature, hostKeyProof } = request;

    if (
      !ISSUER_ID.test(attestation.issuerId) ||
      !HEX_SERVER_ID.test(attestation.serverId) ||
      !OWNER_MEMBER_ID.test(attestation.ownerMemberId) ||
      !ENROLL_NONCE.test(attestation.nonce)
    ) {
      return reject("invalid-request", 400, "invalid attestation identifiers");
    }

    if (!validPublicAppSlot(attestation.user, attestation.app)) {
      return reject(
        "invalid-slot",
        400,
        "invalid public user/app slot in attestation",
      );
    }

    const issuerKey = this.issuerKeys.get(attestation.issuerId);
    if (!issuerKey) {
      return reject("unknown-issuer", 403, "untrusted route-attest issuer");
    }

    const hostPubKey = decodeEd25519PublicKey(attestation.hostSigningPublicKey);
    const decodedIssuerSig = decodeEd25519Signature(issuerSignature);
    const decodedHostProof = decodeEd25519Signature(hostKeyProof);
    if (!hostPubKey || !decodedIssuerSig || !decodedHostProof) {
      return reject(
        "invalid-request",
        400,
        "invalid host key or signature encoding",
      );
    }

    // 1) Verify issuer signature over canonical route attestation.
    if (
      !verifyEd25519(
        issuerKey,
        managedHostAttestationMessage(attestation),
        decodedIssuerSig,
      )
    ) {
      return reject(
        "invalid-issuer-signature",
        401,
        "issuer route attestation signature verification failed",
      );
    }

    // 2) Verify host key ownership proof (proves caller holds private key for hostSigningPublicKey).
    if (
      !verifyEd25519(
        hostPubKey,
        managedHostKeyProofMessage(attestation),
        decodedHostProof,
      )
    ) {
      return reject(
        "invalid-host-key-proof",
        401,
        "host key ownership proof verification failed",
      );
    }

    // 3) Validate issuedAt, expiresAt, and bounded TTL.
    const issuedAtMs = Date.parse(attestation.issuedAt);
    const expiresAtMs = Date.parse(attestation.expiresAt);
    if (
      !Number.isFinite(issuedAtMs) ||
      !Number.isFinite(expiresAtMs) ||
      expiresAtMs <= issuedAtMs
    ) {
      return reject("invalid-request", 400, "invalid attestation timestamps");
    }
    if (expiresAtMs <= now) {
      return reject(
        "attestation-expired",
        401,
        "route attestation has expired",
      );
    }
    if (issuedAtMs > now + this.clockSkewMs) {
      return reject(
        "attestation-not-yet-valid",
        401,
        "route attestation issuedAt is in the future",
      );
    }
    if (expiresAtMs - issuedAtMs > this.maxTtlMs) {
      return reject(
        "attestation-ttl-exceeded",
        400,
        "route attestation exceeds maximum allowed lifetime",
      );
    }

    const revoked = this.revoked.get(`${attestation.issuerId}:${attestation.serverId}:${attestation.ownerMemberId}`);
    if (revoked && issuedAtMs <= revoked.before) return reject("attestation-expired", 401, "computer enrollment was revoked");
    // Identical live requests are idempotent; a different use of a nonce is refused.
    const fingerprint = Buffer.from(managedHostAttestationMessage(attestation)).toString("base64url") + ":" + issuerSignature + ":" + hostKeyProof;
    const accepted = this.accepted.get(`${attestation.issuerId}:${attestation.nonce}`);
    if (accepted?.fingerprint === fingerprint && this.hosts.get(attestation.serverId)?.user === attestation.user)
      return accepted.outcome;
    // 4) Single-use nonce replay check.
    const nonceKey = `${attestation.issuerId}:${attestation.nonce}`;
    if (this.usedNonces.has(nonceKey)) {
      return reject(
        "nonce-replayed",
        409,
        "enrollment nonce has already been used",
      );
    }

    // 5) Conflict refusal against static operator pins and existing dynamic enrollments.
    if (staticView.memberServiceServerIds?.has(attestation.serverId)) {
      return reject(
        "host-key-conflict",
        409,
        "serverId is reserved for member service binding",
      );
    }
    const staticKey = staticView.trustedHostKeys.get(attestation.serverId);
    if (
      staticKey !== undefined &&
      staticKey !== attestation.hostSigningPublicKey
    ) {
      return reject(
        "host-key-conflict",
        409,
        "serverId is already pinned to a different host key",
      );
    }
    const staticOwner = staticView.hostOwnerMemberIds?.get(
      attestation.serverId,
    );
    if (
      staticOwner !== undefined &&
      staticOwner !== attestation.ownerMemberId
    ) {
      return reject(
        "owner-conflict",
        409,
        "serverId is already bound to a different owner",
      );
    }
    const staticRoute = staticView.publicRoutes?.get(attestation.user);
    if (
      staticRoute !== undefined &&
      (staticRoute.serverId !== attestation.serverId ||
        staticRoute.ownerMemberId !== attestation.ownerMemberId)
    ) {
      return reject(
        "route-slot-conflict",
        409,
        "public handle is statically pinned to a different host or owner",
      );
    }
    if (
      staticView.publicUserId === attestation.user &&
      staticView.publicServerId !== undefined &&
      staticView.publicServerId !== attestation.serverId
    ) {
      return reject(
        "route-slot-conflict",
        409,
        "public handle is pinned to the single-user relay host",
      );
    }
    for (const [staticUser, route] of staticView.publicRoutes ?? []) {
      if (
        route.serverId === attestation.serverId &&
        staticUser !== attestation.user
      ) {
        return reject(
          "route-slot-conflict",
          409,
          "serverId is already statically mapped to a different public handle",
        );
      }
    }

    let existingHost = this.hosts.get(attestation.serverId);
    if (existingHost) {
      if (existingHost.hostSigningPublicKey !== attestation.hostSigningPublicKey) {
        return reject(
          "host-key-conflict",
          409,
          "serverId is already enrolled with a different host key",
        );
      }
      if (existingHost.ownerMemberId !== attestation.ownerMemberId) {
        return reject(
          "owner-conflict",
          409,
          "serverId is already enrolled by a different owner",
        );
      }
      if (existingHost.user !== attestation.user && issuedAtMs <= existingHost.issuedAtMs) {
        return reject("route-slot-conflict", 409, "new handle requires a newer attestation");
      }
    }

    const existingUserServer = this.userToServer.get(attestation.user);
    if (
      existingUserServer !== undefined &&
      existingUserServer !== attestation.serverId &&
      !(attestation.takeover === true && this.hosts.get(existingUserServer)?.ownerMemberId === attestation.ownerMemberId)
    ) {
      return reject(
        "route-slot-conflict",
        409,
        "another computer already answers this address",
      );
    }

    if (existingHost && existingHost.user !== attestation.user) {
      if (this.userToServer.get(existingHost.user) === attestation.serverId) this.userToServer.delete(existingHost.user);
      this.hosts.delete(attestation.serverId); existingHost = undefined;
    }
    if (existingUserServer && existingUserServer !== attestation.serverId) this.hosts.delete(existingUserServer);
    // 6) Record nonce and activate host + owner<->app slot binding.
    this.usedNonces.set(nonceKey, expiresAtMs);
    if (existingHost) {
      existingHost.issuedAtMs = Math.max(existingHost.issuedAtMs, issuedAtMs);
      existingHost.expiresAtMs = Math.max(
        existingHost.expiresAtMs,
        expiresAtMs,
      );
      existingHost.apps.set(
        attestation.app,
        Math.max(existingHost.apps.get(attestation.app) ?? 0, expiresAtMs),
      );
    } else {
      const apps = new Map<string, number>([[attestation.app, expiresAtMs]]);
      this.hosts.set(attestation.serverId, {
        issuedAtMs,
        serverId: attestation.serverId,
        hostSigningPublicKey: attestation.hostSigningPublicKey,
        ownerMemberId: attestation.ownerMemberId,
        user: attestation.user,
        issuerId: attestation.issuerId,
        expiresAtMs,
        apps,
      });
      this.userToServer.set(attestation.user, attestation.serverId);
    }

    const outcome: ManagedHostEnrollmentOutcome = {
      ok: true,
      serverId: attestation.serverId,
      ownerMemberId: attestation.ownerMemberId,
      user: attestation.user,
      app: attestation.app,
      expiresAt: attestation.expiresAt,
      expiresAtMs,
    };
    this.accepted.set(nonceKey, { fingerprint, outcome });
    return outcome;
  }

  revoke(raw: unknown): { ok: boolean; status: number; serverId?: string } {
    this.pruneExpired();
    try {
      const { revocation: p, issuerSignature } = raw as { revocation: ManagedHostRevocationPayload; issuerSignature: string };
      const issuer = this.issuerKeys.get(p.issuerId);
      const signature = decodeEd25519Signature(issuerSignature);
      const issued = Date.parse(p.issuedAt), expires = Date.parse(p.expiresAt), before = Date.parse(p.issuedBefore), now = this.nowFn();
      if (p.schema !== 'elanous-relay-host-revoke/v1' || !HEX_SERVER_ID.test(p.serverId) || !OWNER_MEMBER_ID.test(p.ownerMemberId) || !ENROLL_NONCE.test(p.nonce) || !issuer || !signature || !Number.isFinite(before) || !Number.isFinite(issued) || !Number.isFinite(expires) || issued > now + this.clockSkewMs || expires <= now || expires <= issued || expires - issued > enrollmentPolicy.revokeTtlMs || before > issued + this.clockSkewMs || !verifyEd25519(issuer, managedHostRevokeMessage(p), signature)) return { ok: false, status: 401 };
      const nonce = `revoke:${p.issuerId}:${p.nonce}`;
      if (this.usedNonces.has(nonce)) return { ok: false, status: 409 };
      this.usedNonces.set(nonce, expires);
      const key = `${p.issuerId}:${p.serverId}:${p.ownerMemberId}`;
      this.revoked.set(key, { before: Math.max(before, this.revoked.get(key)?.before ?? before), until: now + this.maxTtlMs + this.clockSkewMs });
      const host = this.hosts.get(p.serverId);
      if (host?.issuerId === p.issuerId && host.ownerMemberId === p.ownerMemberId) {
        // The registry records latest issue time to avoid a delayed revoke cutting a newer lease.
        if ((host.issuedAtMs ?? 0) <= before) {
          this.hosts.delete(p.serverId);
          if (this.userToServer.get(host.user) === p.serverId) this.userToServer.delete(host.user);
          return { ok: true, status: 200, serverId: p.serverId };
        }
      }
      return { ok: true, status: 200 };
    } catch { return { ok: false, status: 400 }; }
  }

  getHost(serverId: string): EnrolledManagedHostRecord | undefined {
    this.pruneExpired();
    return this.hosts.get(serverId);
  }

  /** One cleaning for all sockets, however many computers are connected. */
  liveServerIds(): ReadonlySet<string> {
    this.pruneExpired();
    return new Set(this.hosts.keys());
  }

  getHostKey(serverId: string): string | undefined {
    return this.getHost(serverId)?.hostSigningPublicKey;
  }

  getHostOwner(serverId: string): string | undefined {
    return this.getHost(serverId)?.ownerMemberId;
  }

  getRouteForUser(user: string): PublicDispatchRoute | undefined {
    this.pruneExpired();
    const serverId = this.userToServer.get(user);
    if (!serverId) return undefined;
    const host = this.hosts.get(serverId);
    if (!host) return undefined;
    return { serverId: host.serverId, ownerMemberId: host.ownerMemberId };
  }

  getPublicReadExpiry(user: string, app: string): number | undefined {
    this.pruneExpired();
    const serverId = this.userToServer.get(user);
    if (!serverId) return undefined;
    const host = this.hosts.get(serverId);
    return app ? host?.apps.get(app) : undefined;
  }

  listPublicReadableAppsForUser(user: string): string[] {
    this.pruneExpired();
    const serverId = this.userToServer.get(user);
    if (!serverId) return [];
    const host = this.hosts.get(serverId);
    if (!host) return [];
    return [...host.apps.keys()].filter(Boolean).map((app) => `${user}/${app}`);
  }
}

export interface ManagedHostRevocationPayload {
 readonly schema: 'elanous-relay-host-revoke/v1'; readonly issuerId:string;
 readonly serverId:string; readonly ownerMemberId:string; readonly issuedBefore:string;
 readonly nonce:string; readonly issuedAt:string; readonly expiresAt:string;
}
export function managedHostRevokeMessage(p: ManagedHostRevocationPayload): Uint8Array {
 return Buffer.from('elanous-relay-host-revoke-v1:'+JSON.stringify({schema:p.schema,issuerId:p.issuerId,serverId:p.serverId,ownerMemberId:p.ownerMemberId,issuedBefore:p.issuedBefore,nonce:p.nonce,issuedAt:p.issuedAt,expiresAt:p.expiresAt}));
}
