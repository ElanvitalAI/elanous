import { describe, expect, test } from 'bun:test';
import { existsSync, lstatSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CloudStsBroker, NexusOidcIssuer, type CloudStsProvider } from './cloud-sts.js';
import { readSupplyLedger, type SupplyPolicy } from './supply.js';

describe('offline STS lifecycle', () => {
  test('aliases and separate brokers cannot revoke a replacement; final symlinks are not followed', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'sts-alias-'));
    try {
      const nowMs = Date.parse('2026-12-01T12:00:00Z');
      const path = join(dir, 'sts.json');
      const aliasDir = join(dir, 'alias');
      symlinkSync(dir, aliasDir);
      const victim = join(dir, 'victim');
      writeFileSync(victim, 'untouched', { mode: 0o644 });
      symlinkSync(victim, path);
      let calls = 0;
      const provider: CloudStsProvider = {
        assumeRoleWithWebIdentity: () => { throw new Error('not used'); },
        assumeRoleFromVault: () => ({ provider: 'aws', accessKeyId: `fake-${++calls}`,
          secretAccessKey: 'fake', sessionToken: 'fake', expiresAtMs: nowMs + 60_000 }),
      };
      const a = new CloudStsBroker({ maxDurationSeconds: 60 });
      const b = new CloudStsBroker({ maxDurationSeconds: 60 });
      const issue = (broker: CloudStsBroker, credFilePath: string) => broker.issue({
        mode: 'vault-exchange', item: 'builder', rawTarget: 'pod:job', roleTarget: 'fake',
        workerId: 'test', actor: 'test', durationSeconds: 60,
        policy: { allow: [{ item: 'builder', targets: ['pod'] }] }, configDir: dir, provider, credFilePath, nowMs,
      });
      const first = await issue(a, path);
      if (!first.ok) throw new Error('first failed');
      expect(lstatSync(path).isSymbolicLink()).toBe(false);
      expect(readFileSync(victim, 'utf8')).toBe('untouched');
      expect(statSync(victim).mode & 0o777).toBe(0o644);
      const second = await issue(b, join(aliasDir, 'sts.json'));
      if (!second.ok) throw new Error('second failed');
      const replacement = readFileSync(path, 'utf8');
      expect(a.revoke({ leaseId: first.lease.leaseId, actor: 'test', configDir: dir, nowMs })).toBe(true);
      expect(readFileSync(path, 'utf8')).toBe(replacement);
      expect(b.revoke({ leaseId: second.lease.leaseId, actor: 'test', configDir: dir, nowMs })).toBe(true);
      expect(existsSync(path)).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
  test('rejects provider credentials with invalid or overlong expiry before injection', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'sts-expiry-'));
    try {
      const now = Date.parse('2026-12-01T12:00:00Z');
      const broker = new CloudStsBroker({ maxDurationSeconds: 60 });
      const credFilePath = join(dir, 'sts.json');
      for (const expiresAtMs of [now, now - 1, now + 60_001, Number.NaN, Number.POSITIVE_INFINITY]) {
        const provider: CloudStsProvider = {
          assumeRoleWithWebIdentity: () => { throw new Error('not used'); },
          assumeRoleFromVault: () => ({ provider: 'aws', accessKeyId: 'fake', secretAccessKey: 'fake',
            sessionToken: 'fake', expiresAtMs }),
        };
        const result = await broker.issue({ mode: 'vault-exchange', item: 'builder', rawTarget: 'pod:job',
          roleTarget: 'fake-role', workerId: 'test', actor: 'test', durationSeconds: 60,
          policy: { allow: [{ item: 'builder', targets: ['pod'] }] }, configDir: dir,
          provider, credFilePath, nowMs: now });
        expect(result.ok).toBe(false);
        if (!result.ok) expect(result.reason).toBe('sts-exchange-failed');
        expect(existsSync(credFilePath)).toBe(false);
      }
      expect(readSupplyLedger(dir).filter((row) => row.action === 'supply')).toHaveLength(0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('reissues after expiry, fails closed on exchange errors, and does not expose provider errors', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'sts-lifecycle-'));
    try {
      const now = Date.parse('2026-12-01T12:00:00Z');
      let clock = now;
      let calls = 0;
      let fail = true;
      const secret = 'fake-secret-marker';
      const token = 'fake-session-marker';
      let webIdentity = '';
      const provider: CloudStsProvider = {
        assumeRoleWithWebIdentity: (input) => {
          calls++;
          webIdentity = input.webIdentityToken;
          if (fail) throw new Error(`${secret} ${token} ${webIdentity}`);
          return { provider: 'aws', accessKeyId: `fake-key-${calls}`, secretAccessKey: secret,
            sessionToken: token, expiresAtMs: clock + input.durationSeconds * 1000 };
        },
      };
      const broker = new CloudStsBroker({ maxDurationSeconds: 60 });
      const issuer = new NexusOidcIssuer({ issuerUrl: 'https://nexus.example.test', kid: 'test', maxTtlSeconds: 60 });
      const policy: SupplyPolicy = { allow: [{ item: 'builder', targets: ['pod'] }] };
      const credFilePath = join(dir, 'sts.json');
      const issue = () => broker.issue({ mode: 'oidc-federation', item: 'builder', rawTarget: 'pod:job',
        roleTarget: 'fake-role', workerId: 'test', actor: 'test', durationSeconds: 60, policy,
        configDir: dir, provider, oidcIssuer: issuer, oidcAudience: 'test-sts', credFilePath, nowMs: clock });
      const checkFailure = (result: Awaited<ReturnType<typeof issue>>) => {
        expect(result.ok).toBe(false);
        if (result.ok) throw new Error('unexpected success');
        expect(result.reason).toBe('sts-exchange-failed');
        const serialized = JSON.stringify(result);
        expect(serialized.includes(secret) || serialized.includes(token) || serialized.includes(webIdentity)).toBe(false);
      };

      checkFailure(await issue());
      expect(existsSync(credFilePath)).toBe(false);
      fail = false;
      const first = await issue();
      if (!first.ok) throw new Error('first issuance failed');
      expect(broker.isLeaseActive(first.lease.leaseId, now + 59_999)).toBe(true);
      clock = now + 60_000;
      expect(broker.isLeaseActive(first.lease.leaseId, clock)).toBe(false);
      const originalFile = readFileSync(credFilePath, 'utf8');
      fail = true;
      checkFailure(await issue());
      expect(readFileSync(credFilePath, 'utf8') === originalFile).toBe(true);
      expect(broker.isLeaseActive(first.lease.leaseId, clock)).toBe(false);
      fail = false;
      const second = await issue();
      if (!second.ok) throw new Error('reissuance failed');
      expect(second.lease.leaseId === first.lease.leaseId).toBe(false);
      expect(broker.isLeaseActive(second.lease.leaseId, clock)).toBe(true);
      expect(readFileSync(credFilePath, 'utf8') === originalFile).toBe(false);
      expect(statSync(credFilePath).mode & 0o777).toBe(0o600);
      expect(broker.revoke({ leaseId: first.lease.leaseId, actor: 'test', configDir: dir, nowMs: clock })).toBe(true);
      expect(existsSync(credFilePath)).toBe(true);
      expect(broker.revoke({ leaseId: second.lease.leaseId, actor: 'test', configDir: dir, nowMs: clock })).toBe(true);
      expect(existsSync(credFilePath)).toBe(false);
      const ledger = JSON.stringify(readSupplyLedger(dir));
      expect(ledger.includes(secret) || ledger.includes(token) || ledger.includes(webIdentity)).toBe(false);
      expect(readSupplyLedger(dir).filter((row) => row.action === 'refused')).toHaveLength(2);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
