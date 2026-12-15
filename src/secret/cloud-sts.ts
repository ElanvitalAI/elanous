// SECRET-CLOUD-STS (0.4.16):
// Nexus-issued short-lived OIDC / Cloud STS credential federation & injection for remote/cloud workers:
// - Keyless OIDC federation (Nexus = OIDC issuer with discovery + JWKS + Ed25519 signed short-lived JWTs)
//   exchanged via AssumeRoleWithWebIdentity -> short-lived STS credentials.
// - Vault long-lived credential -> short-lived STS exchange fallback.
// - Enforces supply allowlist (`supply.ts`), strict TTL cap, 0600 credential file injection,
//   zero-secret supply ledger audit trail, and lease revocation.

import { createPrivateKey, createPublicKey, generateKeyPairSync, randomUUID, sign, verify, type KeyObject } from 'node:crypto';
import { closeSync, fstatSync, lstatSync, mkdirSync, openSync, realpathSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import {
  appendSupplyLedger,
  checkSupplyAllowed,
  parseSupplyTarget,
  targetLabel,
  type SupplyPolicy,
} from './supply.js';

export interface OidcClaims {
  readonly iss: string;
  readonly sub: string;
  readonly aud: string;
  readonly jti: string;
  readonly iat: number;
  readonly exp: number;
  readonly worker_id: string;
  readonly scope: string;
}

export interface OidcDiscoveryDocument {
  readonly issuer: string;
  readonly jwks_uri: string;
  readonly id_token_signing_alg_values_supported: readonly ['EdDSA'];
  readonly subject_types_supported: readonly ['public'];
}

export interface OidcJwksDocument {
  readonly keys: readonly [
    {
      readonly kty: 'OKP';
      readonly crv: 'Ed25519';
      readonly alg: 'EdDSA';
      readonly use: 'sig';
      readonly kid: string;
      readonly x: string;
    },
  ];
}

export interface CloudStsCredentials {
  readonly provider: 'aws' | 'gcp' | 'azure' | 'cloudflare';
  readonly accessKeyId: string;
  readonly secretAccessKey: string;
  readonly sessionToken: string;
  readonly expiresAtMs: number;
}

export interface CloudStsProvider {
  readonly assumeRoleWithWebIdentity: (input: {
    readonly webIdentityToken: string;
    readonly roleTarget: string;
    readonly sessionName: string;
    readonly durationSeconds: number;
  }) => Promise<CloudStsCredentials> | CloudStsCredentials;
  readonly assumeRoleFromVault?: (input: {
    readonly vaultItem: string;
    readonly roleTarget: string;
    readonly sessionName: string;
    readonly durationSeconds: number;
  }) => Promise<CloudStsCredentials> | CloudStsCredentials;
}

export interface IssuedStsLease {
  readonly leaseId: string;
  readonly mode: 'oidc-federation' | 'vault-exchange';
  readonly item: string;
  readonly target: string;
  readonly roleTarget: string;
  readonly expiresAtMs: number;
  readonly credFilePath?: string;
  readonly revoked: boolean;
}

export type CloudStsIssueResult =
  | {
      readonly ok: true;
      readonly lease: IssuedStsLease;
      readonly env: Readonly<Record<string, string>>;
      readonly oidcJti?: string;
    }
  | {
      readonly ok: false;
      readonly reason:
        | 'invalid-target'
        | 'ttl-exceeds-cap'
        | 'policy-denied'
        | 'vault-exchange-unsupported'
        | 'sts-exchange-failed';
      readonly detail: string;
    };

function toBase64Url(input: Buffer | string): string {
  return Buffer.from(input).toString('base64url');
}

function fromBase64Url(input: string): Buffer {
  return Buffer.from(input, 'base64url');
}

export class NexusOidcIssuer {
  readonly #issuerUrl: string;
  readonly #kid: string;
  readonly #privateKey: KeyObject;
  readonly #publicKey: KeyObject;
  readonly #maxTtlSeconds: number;

  constructor(opts: {
    readonly issuerUrl: string;
    readonly kid: string;
    readonly maxTtlSeconds: number;
    readonly privateKeyPem?: string;
  }) {
    if (!opts.issuerUrl.startsWith('https://')) {
      throw new Error('OIDC issuerUrl must use https://');
    }
    if (!Number.isInteger(opts.maxTtlSeconds) || opts.maxTtlSeconds < 1) {
      throw new Error('maxTtlSeconds must be a positive integer');
    }
    this.#issuerUrl = opts.issuerUrl.replace(/\/+$/, '');
    this.#kid = opts.kid;
    this.#maxTtlSeconds = opts.maxTtlSeconds;
    if (opts.privateKeyPem) {
      this.#privateKey = createPrivateKey(opts.privateKeyPem);
      this.#publicKey = createPublicKey(this.#privateKey);
    } else {
      const pair = generateKeyPairSync('ed25519');
      this.#privateKey = pair.privateKey;
      this.#publicKey = pair.publicKey;
    }
  }

  getDiscoveryDocument(): OidcDiscoveryDocument {
    return {
      issuer: this.#issuerUrl,
      jwks_uri: `${this.#issuerUrl}/.well-known/jwks.json`,
      id_token_signing_alg_values_supported: ['EdDSA'],
      subject_types_supported: ['public'],
    };
  }

  getJwksDocument(): OidcJwksDocument {
    const jwk = this.#publicKey.export({ format: 'jwk' }) as { x?: string };
    return {
      keys: [
        {
          kty: 'OKP',
          crv: 'Ed25519',
          alg: 'EdDSA',
          use: 'sig',
          kid: this.#kid,
          x: jwk.x ?? '',
        },
      ],
    };
  }

  mintToken(opts: {
    readonly subject: string;
    readonly audience: string;
    readonly workerId: string;
    readonly scope: string;
    readonly ttlSeconds: number;
    readonly nowMs: number;
  }): { readonly token: string; readonly claims: OidcClaims } {
    if (!Number.isInteger(opts.ttlSeconds) || opts.ttlSeconds < 1 || opts.ttlSeconds > this.#maxTtlSeconds) {
      throw new Error(`requested OIDC ttlSeconds ${opts.ttlSeconds} exceeds cap ${this.#maxTtlSeconds}`);
    }
    const iat = Math.floor(opts.nowMs / 1000);
    const claims: OidcClaims = {
      iss: this.#issuerUrl,
      sub: opts.subject,
      aud: opts.audience,
      jti: `oidc-${randomUUID()}`,
      iat,
      exp: iat + opts.ttlSeconds,
      worker_id: opts.workerId,
      scope: opts.scope,
    };
    const header = { alg: 'EdDSA', typ: 'JWT', kid: this.#kid };
    const signingInput = `${toBase64Url(JSON.stringify(header))}.${toBase64Url(JSON.stringify(claims))}`;
    const sig = sign(null, Buffer.from(signingInput, 'utf8'), this.#privateKey);
    return {
      token: `${signingInput}.${toBase64Url(sig)}`,
      claims,
    };
  }

  verifyToken(
    token: string,
    opts: { readonly expectedAudience: string; readonly nowMs: number },
  ): { readonly ok: true; readonly claims: OidcClaims } | { readonly ok: false; readonly reason: string } {
    const parts = token.split('.');
    if (parts.length !== 3) return { ok: false, reason: 'malformed-jwt' };
    const [headB64, payloadB64, sigB64] = parts as [string, string, string];
    const signingInput = `${headB64}.${payloadB64}`;
    const validSig = verify(null, Buffer.from(signingInput, 'utf8'), this.#publicKey, fromBase64Url(sigB64));
    if (!validSig) return { ok: false, reason: 'invalid-signature' };

    const claims = JSON.parse(fromBase64Url(payloadB64).toString('utf8')) as OidcClaims;
    if (claims.iss !== this.#issuerUrl) return { ok: false, reason: 'issuer-mismatch' };
    if (claims.aud !== opts.expectedAudience) return { ok: false, reason: 'audience-mismatch' };
    const nowSec = Math.floor(opts.nowMs / 1000);
    if (nowSec >= claims.exp) return { ok: false, reason: 'token-expired' };
    if (claims.iat > nowSec + 60) return { ok: false, reason: 'token-not-yet-valid' };
    return { ok: true, claims };
  }
}

export class CloudStsBroker {
  readonly #leases = new Map<string, IssuedStsLease>();
  // File identity, rather than path spelling or process-local ownership, prevents
  // an older lease from deleting a newer replacement, even across brokers.
  readonly #files = new Map<string, { path: string; dev: number; ino: number }>();
  readonly #maxDurationSeconds: number;

  constructor(opts: { readonly maxDurationSeconds: number }) {
    if (!Number.isInteger(opts.maxDurationSeconds) || opts.maxDurationSeconds < 1) {
      throw new Error('maxDurationSeconds must be a positive integer');
    }
    this.#maxDurationSeconds = opts.maxDurationSeconds;
  }

  async issue(opts: {
    readonly mode: 'oidc-federation' | 'vault-exchange';
    readonly item: string;
    readonly rawTarget: string;
    readonly roleTarget: string;
    readonly workerId: string;
    readonly actor: string;
    readonly durationSeconds: number;
    readonly policy: SupplyPolicy;
    readonly configDir: string;
    readonly provider: CloudStsProvider;
    readonly oidcIssuer?: NexusOidcIssuer;
    readonly oidcAudience?: string;
    readonly credFilePath?: string;
    readonly nowMs: number;
  }): Promise<CloudStsIssueResult> {
    const parsedTarget = parseSupplyTarget(opts.rawTarget);
    if (!parsedTarget) {
      return { ok: false, reason: 'invalid-target', detail: `invalid target: ${opts.rawTarget}` };
    }
    const label = targetLabel(parsedTarget);

    if (!Number.isInteger(opts.durationSeconds) || opts.durationSeconds < 1 || opts.durationSeconds > this.#maxDurationSeconds) {
      appendSupplyLedger(opts.configDir, {
        at: new Date(opts.nowMs).toISOString(),
        who: opts.actor,
        action: 'refused',
        item: opts.item,
        target: label,
        reason: 'ttl-exceeds-cap',
      });
      return {
        ok: false,
        reason: 'ttl-exceeds-cap',
        detail: `durationSeconds ${opts.durationSeconds} exceeds cap ${this.#maxDurationSeconds}`,
      };
    }

    const allowed = checkSupplyAllowed(opts.policy, opts.item, parsedTarget);
    if (!allowed.ok) {
      appendSupplyLedger(opts.configDir, {
        at: new Date(opts.nowMs).toISOString(),
        who: opts.actor,
        action: 'refused',
        item: opts.item,
        target: label,
        reason: allowed.reason,
      });
      return { ok: false, reason: 'policy-denied', detail: allowed.reason };
    }

    let creds: CloudStsCredentials;
    let oidcJti: string | undefined;

    try {
      if (opts.mode === 'oidc-federation') {
        if (!opts.oidcIssuer || !opts.oidcAudience) {
          return { ok: false, reason: 'sts-exchange-failed', detail: 'oidcIssuer and oidcAudience required' };
        }
        const minted = opts.oidcIssuer.mintToken({
          subject: `worker:${opts.workerId}:target:${label}`,
          audience: opts.oidcAudience,
          workerId: opts.workerId,
          scope: opts.item,
          ttlSeconds: opts.durationSeconds,
          nowMs: opts.nowMs,
        });
        oidcJti = minted.claims.jti;
        creds = await opts.provider.assumeRoleWithWebIdentity({
          webIdentityToken: minted.token,
          roleTarget: opts.roleTarget,
          sessionName: `eln-${opts.workerId}`,
          durationSeconds: opts.durationSeconds,
        });
      } else {
        if (!opts.provider.assumeRoleFromVault) {
          return { ok: false, reason: 'vault-exchange-unsupported', detail: 'provider does not support vault exchange' };
        }
        creds = await opts.provider.assumeRoleFromVault({
          vaultItem: opts.item,
          roleTarget: opts.roleTarget,
          sessionName: `eln-${opts.workerId}`,
          durationSeconds: opts.durationSeconds,
        });
      }
      // A provider may ignore the requested duration; never distribute a credential
      // whose real expiration exceeds it (local lease expiry cannot revoke cloud credentials).
      if (!Number.isFinite(creds.expiresAtMs) || creds.expiresAtMs <= opts.nowMs ||
          creds.expiresAtMs > opts.nowMs + opts.durationSeconds * 1000) {
        throw new Error('invalid STS expiration');
      }
    } catch {
      appendSupplyLedger(opts.configDir, {
        at: new Date(opts.nowMs).toISOString(),
        who: opts.actor,
        action: 'refused',
        item: opts.item,
        target: label,
        reason: 'sts-exchange-failed',
      });
      return {
        ok: false,
        reason: 'sts-exchange-failed',
        detail: 'STS credential exchange failed',
      };
    }

    const leaseId = `sts-${randomUUID().slice(0, 12)}`;
    const lease: IssuedStsLease = {
      leaseId,
      mode: opts.mode,
      item: opts.item,
      target: label,
      roleTarget: opts.roleTarget,
      expiresAtMs: creds.expiresAtMs,
      credFilePath: opts.credFilePath,
      revoked: false,
    };

    if (opts.credFilePath) {
      // The containing directory and its ancestors must be trusted against concurrent
      // mutation. Atomic replacement never follows a final-component symlink; it also
      // keeps an old lease's inode distinct from the newly published credential.
      const requested = resolve(opts.credFilePath);
      mkdirSync(dirname(requested), { recursive: true, mode: 0o700 });
      const dir = realpathSync(dirname(requested));
      const path = join(dir, basename(requested));
      const temp = join(dir, `.sts-${randomUUID()}.tmp`);
      const fd = openSync(temp, 'wx', 0o600);
      let published = false;
      try {
        writeFileSync(fd, JSON.stringify({
          provider: creds.provider,
          accessKeyId: creds.accessKeyId,
          secretAccessKey: creds.secretAccessKey,
          sessionToken: creds.sessionToken,
          expiresAt: new Date(creds.expiresAtMs).toISOString(),
        }));
        const { dev, ino } = fstatSync(fd);
        renameSync(temp, path);
        published = true;
        this.#files.set(leaseId, { path, dev, ino });
      } finally {
        closeSync(fd);
        if (!published) unlinkSync(temp);
      }
    }

    this.#leases.set(leaseId, lease);

    // Zero-secret supply ledger entry (never logs token/key values)
    appendSupplyLedger(opts.configDir, {
      at: new Date(opts.nowMs).toISOString(),
      who: opts.actor,
      action: 'supply',
      item: opts.item,
      target: label,
      leaseId,
      via: opts.mode === 'oidc-federation' ? 'cloud-sts-oidc' : 'cloud-sts-vault',
      expiresAt: new Date(creds.expiresAtMs).toISOString(),
    });

    return {
      ok: true,
      lease,
      oidcJti,
      env: {
        AWS_ACCESS_KEY_ID: creds.accessKeyId,
        AWS_SECRET_ACCESS_KEY: creds.secretAccessKey,
        AWS_SESSION_TOKEN: creds.sessionToken,
      },
    };
  }

  revoke(opts: {
    readonly leaseId: string;
    readonly actor: string;
    readonly configDir: string;
    readonly nowMs: number;
  }): boolean {
    const existing = this.#leases.get(opts.leaseId);
    if (!existing || existing.revoked) return false;
    const file = this.#files.get(opts.leaseId);
    if (file) {
      try {
        const current = lstatSync(file.path);
        if (current.isFile() && current.dev === file.dev && current.ino === file.ino) unlinkSync(file.path);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      }
      this.#files.delete(opts.leaseId);
    }
    this.#leases.set(opts.leaseId, { ...existing, revoked: true });
    appendSupplyLedger(opts.configDir, {
      at: new Date(opts.nowMs).toISOString(),
      who: opts.actor,
      action: 'revoke',
      item: existing.item,
      target: existing.target,
      leaseId: existing.leaseId,
      via: existing.mode === 'oidc-federation' ? 'cloud-sts-oidc' : 'cloud-sts-vault',
    });
    return true;
  }

  isLeaseActive(leaseId: string, nowMs: number): boolean {
    const lease = this.#leases.get(leaseId);
    return Boolean(lease && !lease.revoked && nowMs < lease.expiresAtMs);
  }
}
