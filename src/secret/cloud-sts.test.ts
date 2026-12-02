// SECRET-CLOUD-STS (0.4.16):
// Verifies Nexus keyless OIDC issuer (discovery, JWKS, Ed25519 JWT mint/verify/expiry),
// AssumeRoleWithWebIdentity + vault-exchange STS credential injection (0600 file + env),
// supply policy enforcement, TTL cap enforcement, zero-secret supply ledger, and lease revocation.

import { describe, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CloudStsBroker, NexusOidcIssuer, type CloudStsProvider } from './cloud-sts.js';
import { readSupplyLedger, type SupplyPolicy } from './supply.js';

describe('SECRET-CLOUD-STS (0.4.16): Nexus OIDC federation & short-lived Cloud STS broker', () => {
  test('NexusOidcIssuer exposes discovery/JWKS and verifies Ed25519 tokens with audience & expiry checks', () => {
    const sessionCap = 15 * 60;
    const issuer = new NexusOidcIssuer({
      issuerUrl: 'https://nexus.example.test',
      kid: 'nexus-k1',
      maxTtlSeconds: sessionCap,
    });

    const discovery = issuer.getDiscoveryDocument();
    expect(discovery.issuer).toBe('https://nexus.example.test');
    expect(discovery.jwks_uri).toBe('https://nexus.example.test/.well-known/jwks.json');

    const jwks = issuer.getJwksDocument();
    expect(jwks.keys[0]?.kty).toBe('OKP');
    expect(jwks.keys[0]?.crv).toBe('Ed25519');
    expect(jwks.keys[0]?.x).toMatch(/^[A-Za-z0-9_-]{32,}$/);

    const nowMs = Date.parse('2026-12-01T12:00:00Z');
    const minted = issuer.mintToken({
      subject: 'worker:pod-1',
      audience: 'sts.amazonaws.com',
      workerId: 'pod-1',
      scope: 'cloud-aws-builder',
      ttlSeconds: 600,
      nowMs,
    });

    const ok = issuer.verifyToken(minted.token, { expectedAudience: 'sts.amazonaws.com', nowMs: nowMs + 10_000 });
    expect(ok.ok).toBe(true);
    if (ok.ok) expect(ok.claims.worker_id).toBe('pod-1');

    const badAud = issuer.verifyToken(minted.token, { expectedAudience: 'wrong.aud', nowMs: nowMs + 10_000 });
    expect(badAud.ok).toBe(false);

    const expired = issuer.verifyToken(minted.token, { expectedAudience: 'sts.amazonaws.com', nowMs: nowMs + 601_000 });
    expect(expired.ok).toBe(false);
    if (!expired.ok) expect(expired.reason).toBe('token-expired');
  });

  test('issues short-lived STS credentials via OIDC federation, writes 0600 file, keeps ledger zero-secret, enforces policy/TTL, and revokes cleanly', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'cloud-sts-test-'));
    try {
      const sessionCap = 15 * 60;
      const issuer = new NexusOidcIssuer({
        issuerUrl: 'https://nexus.example.test',
        kid: 'nexus-k2',
        maxTtlSeconds: sessionCap,
      });
      const broker = new CloudStsBroker({ maxDurationSeconds: sessionCap });
      const policy: SupplyPolicy = {
        allow: [{ item: 'aws-builder', targets: ['pod', 'host:cloud-runner'] }],
      };

      const syntheticSecret = 'SYNTHETIC-STS-SECRET-VALUE-DO-NOT-LOG';
      const syntheticSession = 'SYNTHETIC-STS-SESSION-TOKEN-DO-NOT-LOG';
      const nowMs = Date.parse('2026-12-01T12:00:00Z');
      let verifiedWebIdentity = false;

      const provider: CloudStsProvider = {
        assumeRoleWithWebIdentity: ({ webIdentityToken, durationSeconds }) => {
          const check = issuer.verifyToken(webIdentityToken, { expectedAudience: 'sts.amazonaws.com', nowMs });
          if (!check.ok) throw new Error(`oidc verify failed: ${check.reason}`);
          verifiedWebIdentity = true;
          return {
            provider: 'aws',
            accessKeyId: 'TESTSTSKEY000001',
            secretAccessKey: syntheticSecret,
            sessionToken: syntheticSession,
            expiresAtMs: nowMs + durationSeconds * 1000,
          };
        },
      };

      // 1. Disallowed target rejected fail-closed
      const denied = await broker.issue({
        mode: 'oidc-federation',
        item: 'aws-builder',
        rawTarget: 'ta:card-1',
        roleTarget: 'arn:aws:iam::000000000000:role/builder',
        workerId: 'w-1',
        actor: 'hand-test',
        durationSeconds: 600,
        policy,
        configDir: dir,
        provider,
        oidcIssuer: issuer,
        oidcAudience: 'sts.amazonaws.com',
        nowMs,
      });
      expect(denied.ok).toBe(false);
      if (!denied.ok) expect(denied.reason).toBe('policy-denied');

      // 2. Over-cap TTL rejected
      const overTtl = await broker.issue({
        mode: 'oidc-federation',
        item: 'aws-builder',
        rawTarget: 'pod:job-1',
        roleTarget: 'arn:aws:iam::000000000000:role/builder',
        workerId: 'w-1',
        actor: 'hand-test',
        durationSeconds: 3600,
        policy,
        configDir: dir,
        provider,
        oidcIssuer: issuer,
        oidcAudience: 'sts.amazonaws.com',
        nowMs,
      });
      expect(overTtl.ok).toBe(false);
      if (!overTtl.ok) expect(overTtl.reason).toBe('ttl-exceeds-cap');

      // 3. Valid keyless OIDC federation succeeds, writes 0600 file, zero secret values in ledger
      const credFilePath = join(dir, 'injected', 'sts.json');
      const issued = await broker.issue({
        mode: 'oidc-federation',
        item: 'aws-builder',
        rawTarget: 'pod:job-1',
        roleTarget: 'arn:aws:iam::000000000000:role/builder',
        workerId: 'w-1',
        actor: 'hand-test',
        durationSeconds: 600,
        policy,
        configDir: dir,
        provider,
        oidcIssuer: issuer,
        oidcAudience: 'sts.amazonaws.com',
        credFilePath,
        nowMs,
      });
      expect(verifiedWebIdentity).toBe(true);
      expect(issued.ok).toBe(true);
      if (!issued.ok) throw new Error('expected ok');
      expect(broker.isLeaseActive(issued.lease.leaseId, nowMs + 1000)).toBe(true);
      expect(statSync(credFilePath).mode & 0o777).toBe(0o600);

      // Ledger MUST NOT contain any secret value
      const rawLedger = readFileSync(join(dir, 'secret-supply-ledger', 'supply.jsonl'), 'utf8');
      expect(rawLedger).not.toContain(syntheticSecret);
      expect(rawLedger).not.toContain(syntheticSession);
      expect(readSupplyLedger(dir).some((r) => r.action === 'supply' && r.via === 'cloud-sts-oidc')).toBe(true);

      // 4. Revocation deletes injected file and marks lease inactive
      const revoked = broker.revoke({
        leaseId: issued.lease.leaseId,
        actor: 'hand-test',
        configDir: dir,
        nowMs: nowMs + 2000,
      });
      expect(revoked).toBe(true);
      expect(existsSync(credFilePath)).toBe(false);
      expect(broker.isLeaseActive(issued.lease.leaseId, nowMs + 3000)).toBe(false);
      expect(readSupplyLedger(dir).some((r) => r.action === 'revoke' && r.leaseId === issued.lease.leaseId)).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
