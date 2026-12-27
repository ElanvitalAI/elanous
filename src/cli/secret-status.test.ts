import { afterEach, beforeEach, expect, test } from 'bun:test';
import { Command } from 'commander';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { registerSecretStatusCommand, type SecretStatusReport } from './secret-status.js';
import type { InventoryFs, InventoryStat } from '../nexus/config/secrets/vault/inventory.js';
import type { VaultEvent } from '../nexus/config/secrets/vault/events.js';
import { vaultEnvelopePath } from '../nexus/config/secrets/vault/store.js';
import { STATIC_LEASE_LEDGER_DIR, STATIC_LEASE_RECORD_FORMAT } from '../secret/static-lease.js';
import { SECRET_LEASE_STORE_FILE, SECRET_LEASE_STORE_VERSION } from '../secret/lease-store.js';

const CANARY = 'CANARY-secret-status-DO-NOT-LEAK-8a2f';
let root: string;

beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'elanous-secret-status-')); });
afterEach(() => { rmSync(root, { recursive: true, force: true }); });

function file(mode: number): InventoryStat {
  return { mode, uid: 501, isFile: () => true, isDirectory: () => false, isSymbolicLink: () => false };
}

async function runStatus(args: string[], opts: {
  home?: string;
  configDir: string;
  vaultDir: string;
  fs?: InventoryFs;
  now?: Date;
}) {
  const lines: string[] = [];
  const errors: string[] = [];
  const events: VaultEvent[] = [];
  let code: number | undefined;
  const program = new Command().exitOverride();
  const secret = program.command('secret');
  registerSecretStatusCommand(secret, {
    home: opts.home ?? '/home/fake',
    configDir: opts.configDir,
    vaultDir: opts.vaultDir,
    ...(opts.fs ? { fs: opts.fs } : {}),
    uid: 501,
    host: 'mshq',
    now: () => opts.now ?? new Date('2026-12-25T00:00:00.000Z'),
    emit: (event) => events.push(event),
    output: { log: (line) => lines.push(line), error: (line) => errors.push(line) },
    setExitCode: (value) => { code = value; },
  });
  await program.parseAsync(['node', 'eln', 'secret', 'status', ...args]);
  return { lines, errors, events, code };
}

test('--json reports valid, expiring, expired, and missing credentials with users and zero canary values', async () => {
  const configDir = join(root, 'config');
  const vaultDir = join(configDir, 'vault');
  const ledgerDir = join(configDir, STATIC_LEASE_LEDGER_DIR);
  mkdirSync(join(vaultDir, 'items'), { recursive: true });
  mkdirSync(ledgerDir, { recursive: true });

  writeFileSync(join(vaultDir, 'index.json'), JSON.stringify({
    version: 1,
    items: [
      { id: 'cred:alpha.api_key', kind: 'static', provider: 'alpha', ownerHost: 'mshq', allowedHosts: ['msb1'], expiresAt: '2027-02-01T00:00:00.000Z', createdAt: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-01T00:00:00.000Z', generation: 1 },
      { id: 'cred:beta.api_key', kind: 'static', provider: 'beta', ownerHost: 'mshq', allowedHosts: [], expiresAt: '2026-12-27T00:00:00.000Z', createdAt: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-01T00:00:00.000Z', generation: 1 },
      { id: 'cred:gamma.api_key', kind: 'static', provider: 'gamma', ownerHost: 'mshq', allowedHosts: ['msb3'], createdAt: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-01T00:00:00.000Z', generation: 1 },
      { id: 'oauth:codex:acct1', kind: 'oauth', provider: 'codex', ownerHost: 'mshq', allowedHosts: [], expiresAt: '2026-12-24T00:00:00.000Z', createdAt: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-01T00:00:00.000Z', generation: 0 },
    ],
  }));

  writeFileSync(vaultEnvelopePath(vaultDir, 'cred:alpha.api_key'), JSON.stringify({ ciphertext: CANARY }));
  writeFileSync(vaultEnvelopePath(vaultDir, 'cred:beta.api_key'), JSON.stringify({ ciphertext: CANARY }));

  writeFileSync(join(ledgerDir, 'lease-1.json'), JSON.stringify({
    format: STATIC_LEASE_RECORD_FORMAT,
    leaseId: 'lease-1',
    kind: 'static',
    id: 'cred:alpha.api_key',
    envName: 'ALPHA_API_KEY',
    cacheName: 'alpha_api_key',
    target: 'msb2',
    targetType: 'host',
    issuedAt: '2026-12-20T00:00:00.000Z',
    expiresAt: '2027-01-10T00:00:00.000Z',
    fingerprint8: '12345678',
  }));

  writeFileSync(join(configDir, SECRET_LEASE_STORE_FILE), JSON.stringify({
    version: SECRET_LEASE_STORE_VERSION,
    leases: [
      {
        leaseId: 'oauth-1',
        kind: 'oauth',
        provider: 'codex',
        account: 'acct1',
        target: { kind: 'host', host: 'msb4', remoteDir: '/home/msb4/.codex' },
        owner: 'mshq',
        issuedAt: Date.parse('2026-12-20T00:00:00.000Z'),
        expiresAt: Date.parse('2026-12-26T00:00:00.000Z'),
      },
    ],
  }));

  const envAlpha = vaultEnvelopePath(vaultDir, 'cred:alpha.api_key');
  const envBeta = vaultEnvelopePath(vaultDir, 'cred:beta.api_key');
  const fs: InventoryFs = {
    lstat: (path) => {
      if (path === envAlpha || path === envBeta || path === '/home/fake/.cache/beta_api_key') return file(0o100600);
      return undefined;
    },
    readdir: (path) => (path === '/home/fake/.cache' ? ['beta_api_key'] : []),
  };

  const first = await runStatus(['--json'], { configDir, vaultDir, fs });
  const second = await runStatus(['--json'], { configDir, vaultDir, fs });

  expect(first.code).toBe(0);
  expect(second.code).toBe(0);
  expect(first.lines).toEqual(second.lines);

  const parsed = JSON.parse(first.lines.join('\n')) as SecretStatusReport;
  expect(parsed.summary).toEqual({ total: 4, valid: 1, expiring: 1, expired: 1, missing: 1 });
  expect(parsed.items.find((i) => i.name === 'cred:alpha.api_key')).toMatchObject({
    status: 'valid',
    expiry: '2027-02-01T00:00:00.000Z',
    users: ['msb1', 'msb2', 'mshq'],
  });
  expect(parsed.items.find((i) => i.name === 'cred:beta.api_key')).toMatchObject({
    status: 'expiring',
    expiry: '2026-12-27T00:00:00.000Z',
    users: ['mshq', '~/.cache/beta_api_key'],
  });
  expect(parsed.items.find((i) => i.name === 'cred:gamma.api_key')).toMatchObject({
    status: 'missing',
    expiry: null,
    users: ['msb3', 'mshq'],
  });
  expect(parsed.items.find((i) => i.name === 'oauth:codex:acct1')).toMatchObject({
    status: 'expired',
    expiry: '2026-12-24T00:00:00.000Z',
    users: ['msb4', 'mshq'],
  });
  expect([...first.lines, ...first.errors, JSON.stringify(first.events)].join('\n')).not.toContain(CANARY);
});

test('empty vault returns zero counts and exit 0', async () => {
  const configDir = join(root, 'empty-config');
  const vaultDir = join(configDir, 'vault');
  const res = await runStatus(['--json'], { configDir, vaultDir, fs: { lstat: () => undefined, readdir: () => [] } });
  expect(res.code).toBe(0);
  const parsed = JSON.parse(res.lines.join('\n')) as SecretStatusReport;
  expect(parsed.summary).toEqual({ total: 0, valid: 0, expiring: 0, expired: 0, missing: 0 });
  expect(parsed.items).toEqual([]);
});

test('corrupt vault metadata and corrupt oauth lease store fail with exit 1 without leaking contents', async () => {
  const configDir = join(root, 'bad-config');
  const vaultDir = join(configDir, 'vault');
  mkdirSync(vaultDir, { recursive: true });
  writeFileSync(join(vaultDir, 'index.json'), `corrupt ${CANARY}`);

  const badMeta = await runStatus(['--json'], { configDir, vaultDir });
  expect(badMeta.code).toBe(1);
  expect(badMeta.errors.join('\n')).toContain('VAULT_META_UNREADABLE');
  expect([...badMeta.lines, ...badMeta.errors].join('\n')).not.toContain(CANARY);

  writeFileSync(join(vaultDir, 'index.json'), JSON.stringify({ version: 1, items: [] }));
  writeFileSync(join(configDir, SECRET_LEASE_STORE_FILE), `corrupt ${CANARY}`);
  const badOauth = await runStatus(['--json'], { configDir, vaultDir });
  expect(badOauth.code).toBe(1);
  expect(badOauth.errors.join('\n')).toContain('oauth lease store unreadable');
  expect([...badOauth.lines, ...badOauth.errors].join('\n')).not.toContain(CANARY);
});
