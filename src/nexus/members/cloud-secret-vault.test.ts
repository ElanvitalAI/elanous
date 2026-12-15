import { afterEach, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { Database } from 'bun:sqlite';
import { createHash } from 'node:crypto';
import { createBackupRecoveryKeyPair, createBackupSenderKeyPair, createMemberCloudBackupApi, decryptMemberBackup } from './cloud-backup-e2e.js';
import {
  deleteSecret,
  deleteSecretAsync,
  getSecret,
  getSecretAsync,
  importSecretBatchAsync,
  listSecretIds,
  listSecretIdsAsync,
  registerBackend,
  resetBackendRegistry,
  setSecret,
  setSecretAsync,
  useBackend,
} from '../config/secrets/index.js';
import type { SecretBackend } from '../config/secrets/types.js';
import { createMemberStore } from './member-store.js';
import { createMemberDeviceStore } from './member-devices.js';
import {
  CLOUD_VAULT_TIER_POLICIES,
  createCloudSecretVault,
  encryptApprovedDeviceBackup,
  backupCloudSlot,
  restoreCloudSlot,
  resolveCloudVaultTierPolicy,
  type TrustedVaultPrincipal,
} from './cloud-secret-vault.js';

const cleanup: Array<() => void> = [];
afterEach(() => { for (const fn of cleanup.splice(0)) fn(); });

function fixture(provider: 'gcp' | 'aws' = 'gcp') {
  const dir = mkdtempSync(join(process.cwd(), '.cloud-vault-test-'));
  const memberStore = createMemberStore({ path: join(dir, 'members.sqlite') });
  const values = new Map<string, string>();
  const calls = { get: 0, set: 0, delete: 0, failDelete: false };
  const backend: SecretBackend = {
    id: provider,
    async get(key) { calls.get++; return values.get(key); },
    async set(key, value) { calls.set++; values.set(key, value); },
    async delete(key) { calls.delete++; if (calls.failDelete) throw new Error('fake cloud unavailable'); return values.delete(key); },
    async list() { return [...values.keys()]; },
    async isAvailable() { return { ok: true }; },
  };
  const vaultPath = join(dir, 'vault.sqlite');
  let clock = new Date('2026-11-13T00:00:00Z');
  const revokedSessions = new Set<string>();
  const open = () => createCloudSecretVault({ dbPath: vaultPath, backend, memberStore,
    now: () => clock, isPrincipalActive: p => !revokedSessions.has(p.memberId) });
  let vault = open();
  cleanup.push(() => { vault.close(); memberStore.close(); rmSync(dir, { recursive: true, force: true }); });
  const member = (sub: string) => memberStore.register(
    { sub, email: `${sub}@example.test`, emailVerified: true, name: sub },
    { consents: { privacy: 'v1', terms: 'v1' } },
  );
  const alice = member('alice');
  const bob = member('bob');
  memberStore.provisionPlan({ plan: 'advanced', entitlements: { 'cloud.secret.store': true, 'cloud.secret.use': true } });
  memberStore.assignPlan(alice.id, 'advanced');
  const principal = (memberId: string): TrustedVaultPrincipal => ({ memberId, sessionExpiresAt: '2026-11-14T00:00:00Z' });
  return { memberStore, values, calls, backend, vaultPath, get vault() { return vault; }, reopen() { vault.close(); vault = open(); },
    second() { const other = open(); cleanup.unshift(() => other.close()); return other; },
    advance(ms: number) { clock = new Date(clock.getTime() + ms); }, revokeSession(memberId: string) { revokedSessions.add(memberId); },
    alice: principal(alice.id), bob: principal(bob.id) };
}

test('trusted principal uses real member plan seam and fake backend; owner and purpose stay bound', async () => {
  const f = fixture();
  const input = { provider: 'gcp' as const, purposes: ['cloud.deploy'], value: 'CANARY-private-value' };
  await expect(f.vault.register(f.bob, input)).rejects.toThrow('CLOUD_VAULT_PLAN_DENIED');
  expect(f.calls.set).toBe(0);
  const forgedBody = { ...input, memberId: f.bob.memberId }; // runtime input can contain an untrusted owner
  const item = await f.vault.register(f.alice, forgedBody);
  expect(item).toMatchObject({ provider: 'gcp', generation: 1, state: 'active' });
  expect(JSON.stringify(item)).not.toContain(input.value);
  expect(f.vault.list(f.bob)).toEqual([]);
  await expect(f.vault.use(f.bob, item.id, 'cloud.deploy', async () => 'bad')).rejects.toThrow('CLOUD_VAULT_PLAN_DENIED');
  f.memberStore.assignPlan(f.bob.memberId, 'advanced');
  await expect(f.vault.use(f.bob, item.id, 'cloud.deploy', async () => 'bad')).rejects.toThrow('CLOUD_VAULT_NOT_FOUND');
  expect(f.calls.get).toBe(0);
  await expect(f.vault.use(f.alice, item.id, 'cloud.read', async () => 'bad')).rejects.toThrow('CLOUD_VAULT_USE_DENIED');
  const used = await f.vault.use(f.alice, item.id, 'cloud.deploy', async value => value === input.value);
  expect(used).toBe(true);
  expect(f.vault.auditEvents(f.alice, item.id)).toEqual(['register-pending', 'registered', 'use-authorized']);
  expect(() => f.vault.auditEvents(f.bob, item.id)).toThrow('CLOUD_VAULT_NOT_FOUND');
  await expect(f.vault.register({ ...f.alice, sessionRevoked: true }, input)).rejects.toThrow('CLOUD_VAULT_SESSION_DENIED');
  await expect(f.vault.register({ ...f.alice, sessionExpiresAt: '2026-11-12T00:00:00Z' }, input)).rejects.toThrow('CLOUD_VAULT_SESSION_DENIED');
  f.revokeSession(f.alice.memberId);
  await expect(f.vault.use(f.alice, item.id, 'cloud.deploy', async () => 'bad')).rejects.toThrow('CLOUD_VAULT_SESSION_DENIED');
  expect(f.calls.set).toBe(1);
});

test('downgrade keeps metadata and revoke; durable deny survives cloud deletion failure and restart', async () => {
  const f = fixture('aws');
  const item = await f.vault.register(f.alice, { provider: 'aws', purposes: ['cloud.deploy'], value: 'CANARY-revoke' });
  f.memberStore.assignPlan(f.alice.memberId, 'free');
  expect(f.vault.list(f.alice)).toHaveLength(1);
  await expect(f.vault.register(f.alice, { provider: 'aws', purposes: ['cloud.deploy'], value: 'denied' })).rejects.toThrow('CLOUD_VAULT_PLAN_DENIED');
  await expect(f.vault.rotate(f.alice, item.id, 'denied')).rejects.toThrow('CLOUD_VAULT_PLAN_DENIED');
  await expect(f.vault.use(f.alice, item.id, 'cloud.deploy', async () => true)).rejects.toThrow('CLOUD_VAULT_PLAN_DENIED');
  f.calls.failDelete = true;
  expect((await f.vault.revoke(f.alice, item.id)).state).toBe('pending-deletion');
  expect(f.values.size).toBe(1);
  f.reopen();
  expect(f.vault.list(f.alice)[0]?.state).toBe('pending-deletion');
  await expect(f.vault.use(f.alice, item.id, 'cloud.deploy', async () => true)).rejects.toThrow();
  f.calls.failDelete = false;
  expect(await f.vault.reconcile()).toMatchObject({ pending: 1, deleted: 0 });
  f.advance(2000);
  expect(await f.vault.reconcile()).toMatchObject({ pending: 0, deleted: 1 });
  expect(f.values.size).toBe(0);
  expect(f.vault.list(f.alice)).toEqual([]);
  expect(f.vault.auditEvents(f.alice, item.id)).toContain('revoked-local');
});

test('rotate fences generations and cleans old remote version; quota rejects before remote write', async () => {
  const f = fixture();
  const item = await f.vault.register(f.alice, { provider: 'gcp', purposes: ['cloud.deploy'], value: 'old' });
  const rotated = await f.vault.rotate(f.alice, item.id, 'new');
  expect(rotated.generation).toBe(2);
  expect(f.values.size).toBe(1);
  expect(await f.vault.use(f.alice, item.id, 'cloud.deploy', async value => value)).toBe('new');
  for (let i = 1; i < 5; i++) await f.vault.register(f.alice, { provider: 'gcp', purposes: ['cloud.deploy'], value: String(i) });
  const writes = f.calls.set;
  await expect(f.vault.register(f.alice, { provider: 'gcp', purposes: ['cloud.deploy'], value: 'sixth' })).rejects.toThrow('CLOUD_VAULT_QUOTA');
  await expect(f.vault.rotate(f.alice, item.id, '😀'.repeat(2049))).rejects.toThrow('CLOUD_VAULT_VALUE_INVALID');
  expect(f.calls.set).toBe(writes);
});

test('revoke racing an in-flight rotate never reactivates the secret', async () => {
  const f = fixture();
  const item = await f.vault.register(f.alice, { provider: 'gcp', purposes: ['cloud.deploy'], value: 'old' });
  const otherProcess = f.second();
  const originalSet = f.backend.set;
  let release!: () => void;
  const barrier = new Promise<void>(resolve => { release = resolve; });
  f.backend.set = async (key, value) => { await barrier; return originalSet(key, value); };
  const rotation = f.vault.rotate(f.alice, item.id, 'new');
  await otherProcess.revoke(f.alice, item.id);
  release();
  await expect(rotation).rejects.toThrow('CLOUD_VAULT_ROTATE_FAILED');
  await f.vault.reconcile();
  expect(f.vault.list(f.alice)).toEqual([]);
  expect(f.values.size).toBe(0);
});

test('remote write followed by failure stays denied and is cleaned after restart', async () => {
  const f = fixture();
  const originalSet = f.backend.set;
  f.backend.set = async (key, value) => { await originalSet(key, value); throw new Error('fake crash after write'); };
  await expect(f.vault.register(f.alice, { provider: 'gcp', purposes: ['cloud.deploy'], value: 'CANARY-orphan' }))
    .rejects.toThrow('CLOUD_VAULT_STORE_FAILED');
  expect(f.values.size).toBe(1);
  f.reopen();
  expect(f.vault.list(f.alice)[0]?.state).toBe('pending-deletion');
  expect(await f.vault.reconcile()).toMatchObject({ pending: 0, deleted: 1 });
  expect(f.values.size).toBe(0);
});

test('plan downgrade during remote rotation cannot activate the new generation', async () => {
  const f = fixture();
  const item = await f.vault.register(f.alice, { provider: 'gcp', purposes: ['cloud.deploy'], value: 'old' });
  const originalSet = f.backend.set;
  let release!: () => void;
  const barrier = new Promise<void>(resolve => { release = resolve; });
  f.backend.set = async (key, value) => { await barrier; return originalSet(key, value); };
  const rotation = f.vault.rotate(f.alice, item.id, 'new');
  f.memberStore.assignPlan(f.alice.memberId, 'free');
  release();
  await expect(rotation).rejects.toThrow('CLOUD_VAULT_ROTATE_FAILED');
  await f.vault.reconcile();
  expect(f.vault.list(f.alice)[0]?.generation).toBe(1);
  expect(f.values.size).toBe(1);
  expect([...f.values.values()]).toEqual(['old']);
});

test('malformed and zero plan quotas fail before any remote write', async () => {
  const f = fixture();
  const input = { provider: 'gcp' as const, purposes: ['cloud.deploy'], value: 'credential' };
  f.memberStore.provisionPlan({ plan: 'advanced', entitlements: {
    'cloud.secret.store': true, 'cloud.secret.use': true, 'cloud.secret.maxItems': 'five',
  } });
  await expect(f.vault.register(f.alice, input)).rejects.toThrow('CLOUD_VAULT_PLAN_INVALID');
  f.memberStore.provisionPlan({ plan: 'advanced', entitlements: {
    'cloud.secret.store': true, 'cloud.secret.use': true, 'cloud.secret.maxBytes': 0,
  } });
  await expect(f.vault.register(f.alice, input)).rejects.toThrow('CLOUD_VAULT_VALUE_INVALID');
  expect(f.calls.set).toBe(0);
});

test('packet maxItems quota blocks the second registration before remote write', async () => {
  const f = fixture();
  f.memberStore.provisionPlan({ plan: 'advanced', entitlements: {
    'cloud.secret.store': true, 'cloud.secret.use': true, 'cloud.secret.maxItems': 1,
  } });
  const input = { provider: 'gcp' as const, purposes: ['cloud.deploy'], value: 'credential' };
  await f.vault.register(f.alice, input);
  await expect(f.vault.register(f.alice, input)).rejects.toThrow('CLOUD_VAULT_QUOTA');
  expect(f.calls.set).toBe(1);
  expect(f.vault.list(f.alice)).toHaveLength(1);
});

test('second service cannot reconcile a generation while backend set is in flight', async () => {
  const f = fixture();
  const secondService = f.second();
  const originalSet = f.backend.set;
  let release!: () => void;
  const barrier = new Promise<void>(resolve => { release = resolve; });
  f.backend.set = async (key, value) => { await originalSet(key, value); await barrier; };
  const registration = f.vault.register(f.alice, { provider: 'gcp', purposes: ['cloud.deploy'], value: 'credential' });
  expect(f.values.size).toBe(1);
  expect(await secondService.reconcile()).toEqual({ pending: 1, deleted: 0 });
  expect(f.values.size).toBe(1);
  release();
  const item = await registration;
  expect(item.state).toBe('active');
  expect(await secondService.use(f.alice, item.id, 'cloud.deploy', async value => value)).toBe('credential');
});

test('expired writer lease fences activation if cleanup runs before set returns', async () => {
  const f = fixture();
  const secondService = f.second();
  const originalSet = f.backend.set;
  let release!: () => void;
  const barrier = new Promise<void>(resolve => { release = resolve; });
  f.backend.set = async (key, value) => { await originalSet(key, value); await barrier; };
  const registration = f.vault.register(f.alice, { provider: 'gcp', purposes: ['cloud.deploy'], value: 'credential' });
  f.advance(5 * 60_000 + 1);
  expect(await secondService.reconcile()).toEqual({ pending: 0, deleted: 1 });
  release();
  await expect(registration).rejects.toThrow('CLOUD_VAULT_STORE_FAILED');
  await secondService.reconcile();
  expect(f.vault.list(f.alice)).toEqual([]);
  expect(f.values.size).toBe(0);
});

test('second service cannot clean a pending rotation before its remote write resolves', async () => {
  const f = fixture();
  const item = await f.vault.register(f.alice, { provider: 'gcp', purposes: ['cloud.deploy'], value: 'old' });
  const secondService = f.second();
  const originalSet = f.backend.set;
  let release!: () => void;
  const barrier = new Promise<void>(resolve => { release = resolve; });
  f.backend.set = async (key, value) => { await originalSet(key, value); await barrier; };
  const rotation = f.vault.rotate(f.alice, item.id, 'new');
  expect(f.values.size).toBe(2);
  expect(await secondService.reconcile()).toEqual({ pending: 1, deleted: 0 });
  release();
  expect((await rotation).generation).toBe(2);
  expect(await secondService.use(f.alice, item.id, 'cloud.deploy', async value => value)).toBe('new');
  expect([...f.values.values()]).toEqual(['new']);
});

test('crashed register writer releases its quota slot terminally after the lease', async () => {
  const f = fixture();
  const originalSet = f.backend.set;
  let release!: () => void;
  const barrier = new Promise<void>(resolve => { release = resolve; });
  f.backend.set = async (key, value) => {
    if (value === 'CANARY-crashed') await barrier; // only the crashing writer stalls
    return originalSet(key, value);
  };
  const crashed = f.vault.register(f.alice, { provider: 'gcp', purposes: ['cloud.deploy'], value: 'CANARY-crashed' });
  void crashed.catch(() => {}); // the writer never resumes: simulated process crash
  const [stuck] = f.vault.list(f.alice);
  expect(stuck?.state).toBe('pending-deletion');
  f.advance(5 * 60_000 + 1);
  expect(await f.second().reconcile()).toEqual({ pending: 0, deleted: 1 });
  expect(f.vault.list(f.alice)).toEqual([]); // no pending zombie: recovery is terminal
  expect(f.vault.auditEvents(f.alice, stuck!.id)).toContain('register-abandoned');
  expect(f.values.has(`member-vault/${stuck!.id}/v1`)).toBe(false);
  for (let i = 0; i < 5; i++) { // the burned quota slot is reusable
    await f.vault.register(f.alice, { provider: 'gcp', purposes: ['cloud.deploy'], value: `fresh-${i}` });
  }
  await expect(f.vault.register(f.alice, { provider: 'gcp', purposes: ['cloud.deploy'], value: 'sixth' }))
    .rejects.toThrow('CLOUD_VAULT_QUOTA');
});

test('crashed rotate writer abandons its pending generation instead of wedging rotation', async () => {
  const f = fixture();
  const item = await f.vault.register(f.alice, { provider: 'gcp', purposes: ['cloud.deploy'], value: 'old' });
  const originalSet = f.backend.set;
  let release!: () => void;
  const barrier = new Promise<void>(resolve => { release = resolve; });
  f.backend.set = async (key, value) => {
    if (value === 'never-lands') await barrier; // only the crashing writer stalls
    return originalSet(key, value);
  };
  const crashed = f.vault.rotate(f.alice, item.id, 'never-lands');
  void crashed.catch(() => {}); // the writer never resumes: simulated process crash
  f.advance(5 * 60_000 + 1);
  expect(await f.second().reconcile()).toEqual({ pending: 0, deleted: 1 });
  const retry = await f.vault.rotate(f.alice, item.id, 'second-attempt'); // no permanent CONFLICT
  expect(retry.generation).toBe(3); // the abandoned target 2 is reserved, never reused
  expect(await f.vault.use(f.alice, item.id, 'cloud.deploy', async value => value)).toBe('second-attempt');
  const events = f.vault.auditEvents(f.alice, item.id);
  expect(events.filter(event => event === 'rotated')).toHaveLength(1);
  expect(events).not.toContain('rotate-failed'); // the crashed attempt never committed or unwound
  expect(f.values.has(`member-vault/${item.id}/v2`)).toBe(false);
});

test('late rotate writer cannot commit once its expired lease fence is consumed', async () => {
  const f = fixture();
  const item = await f.vault.register(f.alice, { provider: 'gcp', purposes: ['cloud.deploy'], value: 'old' });
  const originalSet = f.backend.set;
  let release!: () => void;
  const barrier = new Promise<void>(resolve => { release = resolve; });
  f.backend.set = async (key, value) => { await originalSet(key, value); await barrier; };
  const late = f.vault.rotate(f.alice, item.id, 'late-value');
  f.advance(5 * 60_000 + 1);
  expect(await f.second().reconcile()).toEqual({ pending: 0, deleted: 1 }); // fence consumed, remote v2 deleted
  release(); // the stalled writer resumes long after its lease expired
  await expect(late).rejects.toThrow('CLOUD_VAULT_ROTATE_FAILED');
  expect(f.vault.list(f.alice)[0]?.generation).toBe(1);
  expect(await f.vault.use(f.alice, item.id, 'cloud.deploy', async value => value)).toBe('old');
  await f.vault.reconcile();
  expect([...f.values.values()]).toEqual(['old']);
});

test('late rotate writer cannot steal a newer attempt on the same secret', async () => {
  const f = fixture();
  const item = await f.vault.register(f.alice, { provider: 'gcp', purposes: ['cloud.deploy'], value: 'old' });
  const originalSet = f.backend.set;
  let releaseStale!: () => void;
  const staleBarrier = new Promise<void>(resolve => { releaseStale = resolve; });
  f.backend.set = async (key, value) => {
    if (value === 'stale-value') await staleBarrier; // the stale writer stalls before its write lands
    return originalSet(key, value);
  };
  const stale = f.vault.rotate(f.alice, item.id, 'stale-value');
  f.advance(5 * 60_000 + 1);
  expect(await f.second().reconcile()).toEqual({ pending: 0, deleted: 1 }); // stale fence consumed
  const fresh = await f.vault.rotate(f.alice, item.id, 'fresh-value'); // owner rotates again
  expect(fresh.generation).toBe(3);
  releaseStale(); // the stale write finally lands on its reserved, unreferenced generation
  await expect(stale).rejects.toThrow('CLOUD_VAULT_ROTATE_FAILED');
  expect(await f.vault.use(f.alice, item.id, 'cloud.deploy', async value => value)).toBe('fresh-value');
  expect(f.vault.list(f.alice)[0]?.generation).toBe(3);
  await f.vault.reconcile();
  expect([...f.values.values()]).toEqual(['fresh-value']);
});

test('failed retry cannot reuse a late writer generation after its cleanup fence was consumed', async () => {
  const f = fixture();
  const item = await f.vault.register(f.alice, { provider: 'gcp', purposes: ['cloud.deploy'], value: 'old' });
  const originalSet = f.backend.set;
  let releaseStale!: () => void;
  const staleBarrier = new Promise<void>(resolve => { releaseStale = resolve; });
  f.backend.set = async (key, value) => {
    if (value === 'stale-v2') await staleBarrier;
    if (value === 'failed-v3') throw new Error('fake backend failure');
    return originalSet(key, value);
  };
  const stale = f.vault.rotate(f.alice, item.id, 'stale-v2');
  f.advance(5 * 60_000 + 1);
  const otherProcess = f.second();
  expect(await otherProcess.reconcile()).toEqual({ pending: 0, deleted: 1 });
  await expect(otherProcess.rotate(f.alice, item.id, 'failed-v3'))
    .rejects.toThrow('CLOUD_VAULT_ROTATE_FAILED');
  const fresh = await otherProcess.rotate(f.alice, item.id, 'fresh-v4');
  expect(fresh.generation).toBe(4); // v2 and failed v3 remain burned across services
  releaseStale(); // v2 lands after v4 is already active
  await expect(stale).rejects.toThrow('CLOUD_VAULT_ROTATE_FAILED');
  expect(await otherProcess.use(f.alice, item.id, 'cloud.deploy', async value => value)).toBe('fresh-v4');
  await otherProcess.reconcile();
  expect([...f.values.values()]).toEqual(['fresh-v4']);
});

test('cleanup retry does not extend a pending writer lease', async () => {
  const f = fixture();
  const originalSet = f.backend.set;
  let release!: () => void;
  const barrier = new Promise<void>(resolve => { release = resolve; });
  f.backend.set = async (key, value) => { await originalSet(key, value); await barrier; };
  const registration = f.vault.register(f.alice, { provider: 'gcp', purposes: ['cloud.deploy'], value: 'late' });
  f.advance(5 * 60_000 + 1);
  f.calls.failDelete = true;
  expect(await f.second().reconcile()).toEqual({ pending: 1, deleted: 0 });
  f.calls.failDelete = false;
  release();
  await expect(registration).rejects.toThrow('CLOUD_VAULT_STORE_FAILED');
  await f.vault.reconcile();
  expect(f.vault.list(f.alice)).toEqual([]);
  expect(f.values.size).toBe(0);
});

test('retained cleanup removes a set that lands after the first deletion and writer death', async () => {
  const f = fixture();
  const originalSet = f.backend.set;
  let releaseWrite!: () => void;
  let signalWritten!: () => void;
  const beforeWrite = new Promise<void>(resolve => { releaseWrite = resolve; });
  const written = new Promise<void>(resolve => { signalWritten = resolve; });
  const never = new Promise<void>(() => {});
  f.backend.set = async (key, value) => {
    await beforeWrite;
    await originalSet(key, value);
    signalWritten();
    await never; // process disappears after remote set, before local commit/catch
  };
  const abandoned = f.vault.register(f.alice, { provider: 'gcp', purposes: ['cloud.deploy'], value: 'late-orphan' });
  void abandoned.catch(() => {});
  f.advance(5 * 60_000 + 1);
  const survivor = f.second();
  expect(await survivor.reconcile()).toEqual({ pending: 0, deleted: 1 });
  expect(f.values.size).toBe(0);
  releaseWrite();
  await written;
  expect(f.values.size).toBe(1);
  f.advance(2000);
  expect(await survivor.reconcile()).toMatchObject({ deleted: 1 });
  expect(f.values.size).toBe(0);
  expect(survivor.list(f.alice)).toEqual([]);
});

test('versioned cleanup preserves a renewed intent when concurrent reconcilers finish out of order', async () => {
  const f = fixture();
  const originalSet = f.backend.set;
  const originalDelete = f.backend.delete;
  let releaseWrite!: () => void;
  const beforeWrite = new Promise<void>(resolve => { releaseWrite = resolve; });
  f.backend.set = async (key, value) => { await beforeWrite; return originalSet(key, value); };
  const late = f.vault.register(f.alice, { provider: 'gcp', purposes: ['cloud.deploy'], value: 'late-write' });
  f.advance(5 * 60_000 + 1);
  let signalFirstDelete!: () => void;
  let releaseFirstDelete!: () => void;
  const firstDeleted = new Promise<void>(resolve => { signalFirstDelete = resolve; });
  const firstBarrier = new Promise<void>(resolve => { releaseFirstDelete = resolve; });
  let deletes = 0;
  f.backend.delete = async key => {
    await originalDelete(key);
    if (++deletes === 1) { signalFirstDelete(); await firstBarrier; }
    return true;
  };
  const first = f.vault.reconcile();
  await firstDeleted;
  await f.second().reconcile();
  releaseWrite();
  await expect(late).rejects.toThrow('CLOUD_VAULT_STORE_FAILED');
  expect(f.values.size).toBe(1);
  releaseFirstDelete();
  await first;
  await f.vault.reconcile();
  expect(f.values.size).toBe(0);
});

test('legacy cleanup generations migrate into the persistent highwater', async () => {
  const f = fixture();
  const item = await f.vault.register(f.alice, { provider: 'gcp', purposes: ['cloud.deploy'], value: 'old' });
  const db = new Database(f.vaultPath);
  db.query('INSERT INTO vault_cleanup(remote_id,secret_id,next_attempt_at) VALUES (?,?,?)')
    .run(`member-vault/${item.id}/v2`, item.id, '2026-11-13T00:00:00.000Z');
  db.exec('ALTER TABLE vault_secrets DROP COLUMN generation_highwater');
  const legacyColumns = new Set((db.query('PRAGMA table_info(vault_cleanup)').all() as Array<{name: string}>).map(row => row.name));
  for (const column of ['last_deleted_at', 'version', 'retain', 'lease_expires_at'])
    if (legacyColumns.has(column)) db.exec(`ALTER TABLE vault_cleanup DROP COLUMN ${column}`);
  db.close();
  f.reopen();
  const rotated = await f.vault.rotate(f.alice, item.id, 'fresh');
  expect(rotated.generation).toBe(3); // v2 was reserved by the old cleanup row
  expect(await f.vault.use(f.alice, item.id, 'cloud.deploy', async value => value)).toBe('fresh');
});

test('concurrent service openers finish legacy backfill before exposing rotation', async () => {
  const dir = mkdtempSync(join(process.cwd(), '.cloud-vault-migrate-test-'));
  cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, 'vault.sqlite');
  const db = new Database(path, { create: true });
  db.exec(`CREATE TABLE vault_secrets (
    id TEXT PRIMARY KEY, owner TEXT NOT NULL, provider TEXT NOT NULL, purposes TEXT NOT NULL,
    generation INTEGER NOT NULL, pending_generation INTEGER, state TEXT NOT NULL,
    created_at TEXT NOT NULL, revoked_at TEXT);
    CREATE TABLE vault_cleanup (
    remote_id TEXT PRIMARY KEY, secret_id TEXT NOT NULL, attempts INTEGER NOT NULL DEFAULT 0,
    next_attempt_at TEXT NOT NULL DEFAULT '1970-01-01T00:00:00.000Z');`);
  db.query("INSERT INTO vault_secrets VALUES ('legacy','alice','gcp','[\"deploy\"]',1,NULL,'active','2026-11-13T00:00:00Z',NULL)").run();
  db.query("INSERT INTO vault_cleanup(remote_id,secret_id) VALUES ('member-vault/legacy/v3','legacy')").run();
  // The parent writer lock holds both child processes at the migration gate.
  // After release, one must finish every schema/backfill statement before the
  // other opener returns; both must see the same reserved generation.
  db.exec('BEGIN IMMEDIATE');
  const moduleUrl = new URL('./cloud-secret-vault.ts', import.meta.url).href;
  const script = `const {createCloudSecretVault}=await import(${JSON.stringify(moduleUrl)});
    const path=${JSON.stringify(path)};
    const vault=createCloudSecretVault({dbPath:path,backend:{id:'gcp',set:async()=>{},get:async()=>undefined,delete:async()=>{},list:async()=>[],isAvailable:async()=>({ok:true})},memberStore:{memberPlanForMember:()=>null},isPrincipalActive:()=>true});
    const {Database}=await import('bun:sqlite'); const db=new Database(path);
    const highwater=db.query("SELECT generation_highwater FROM vault_secrets WHERE id='legacy'").get().generation_highwater;
    console.log(highwater); db.close(); vault.close();`;
  const children = [0, 1].map(() => Bun.spawn([process.execPath, '-e', script], { stdout: 'pipe', stderr: 'pipe' }));
  await Bun.sleep(100);
  const exitsWhileLocked = children.map(child => child.exitCode);
  db.exec('COMMIT');
  const results = await Promise.all(children.map(async child => ({
    exit: await child.exited,
    out: (await new Response(child.stdout).text()).trim(),
    err: await new Response(child.stderr).text(),
  })));
  expect(exitsWhileLocked).toEqual([null, null]);
  expect(results.map(result => [result.exit, result.out, result.err])).toEqual([[0, '3', ''], [0, '3', '']]);
  expect((db.query("SELECT generation_highwater FROM vault_secrets WHERE id='legacy'").get() as {generation_highwater:number}).generation_highwater).toBe(3);
  const vault = createCloudSecretVault({ dbPath: path,
    backend: { id: 'gcp', set: async () => {}, get: async () => undefined, delete: async () => true,
      list: async () => [], isAvailable: async () => ({ ok: true }) },
    memberStore: { memberPlanForMember: () => ({ plan: 'advanced', entitlements: {'cloud.secret.store': true} }) },
    isPrincipalActive: () => true, now: () => new Date('2026-11-13T00:00:00Z') });
  cleanup.unshift(() => { vault.close(); db.close(); });
  const rotated = await vault.rotate({memberId:'alice',sessionExpiresAt:'2026-11-14T00:00:00Z'}, 'legacy', 'new');
  expect(rotated.generation).toBe(4);
});

test('remote set before local commit followed by process death is cleaned after restart', async () => {
  const f = fixture();
  const item = await f.vault.register(f.alice, { provider: 'gcp', purposes: ['cloud.deploy'], value: 'old' });
  const originalSet = f.backend.set;
  let remoteKey = '';
  let signalWritten!: () => void;
  const written = new Promise<void>(resolve => { signalWritten = resolve; });
  const never = new Promise<void>(() => {});
  f.backend.set = async (key, value) => {
    await originalSet(key, value);
    if (value === 'uncommitted-v2') { remoteKey = key; signalWritten(); await never; }
  };
  const abandoned = f.vault.rotate(f.alice, item.id, 'uncommitted-v2');
  void abandoned.catch(() => {});
  await written;
  expect(f.values.size).toBe(2); // remote set landed, SQLite generation is still v1
  f.reopen(); // original writer dies with no catch/finally cleanup
  expect(f.vault.list(f.alice)[0]?.generation).toBe(1);
  f.advance(5 * 60_000 + 1);
  await f.vault.reconcile();
  expect([...f.values.values()]).toEqual(['old']);
  await originalSet(remoteKey, 'uncommitted-v2'); // remote provider completes a delayed write after client death
  expect(f.values.size).toBe(2);
  f.advance(2000);
  await f.vault.reconcile(); // durable intent must recheck even after an earlier successful delete
  expect([...f.values.values()]).toEqual(['old']);
  expect(f.vault.list(f.alice)[0]?.generation).toBe(1);
});

test('CRED-FREE-TIER-LIMITS: free tier enforces slot, byte-size, and monthly-ops ceilings while paid tier receives higher ceilings', async () => {
  const f = fixture();
  // Provision free tier with explicit cloud-secret entitlements (default free without entitlements stays PLAN_DENIED).
  f.memberStore.provisionPlan({
    plan: 'free',
    entitlements: {
      'cloud.secret.store': true,
      'cloud.secret.use': true,
      'cloud.secret.maxItems': 99, // clamped to free-tier ceiling (2)
      'cloud.secret.maxBytes': 65_536, // clamped to free-tier ceiling (2048)
      'cloud.secret.monthlyOps': 3, // explicit lower monthly ops boundary for testing
    },
  });
  f.memberStore.assignPlan(f.bob.memberId, 'free');

  const freePlan = f.memberStore.memberPlanForMember(f.bob.memberId)!;
  expect(resolveCloudVaultTierPolicy(freePlan)).toEqual({
    slots: CLOUD_VAULT_TIER_POLICIES.free.slots,
    bytes: CLOUD_VAULT_TIER_POLICIES.free.bytes,
    monthlyOps: 3,
  });

  // 1) Byte-size boundary: exact 2048 bytes allowed, 2049 bytes refused BEFORE remote write.
  const exactFreePayload = 'a'.repeat(CLOUD_VAULT_TIER_POLICIES.free.bytes);
  const overFreePayload = 'a'.repeat(CLOUD_VAULT_TIER_POLICIES.free.bytes + 1);
  const writesBeforeOver = f.calls.set;
  await expect(f.vault.register(f.bob, { provider: 'gcp', purposes: ['cloud.deploy'], value: overFreePayload }))
    .rejects.toThrow('CLOUD_VAULT_VALUE_INVALID');
  expect(f.calls.set).toBe(writesBeforeOver);

  const firstFree = await f.vault.register(f.bob, { provider: 'gcp', purposes: ['cloud.deploy'], value: exactFreePayload });
  expect(firstFree.state).toBe('active');
  // Slots are provider-agnostic, but the shared secret door (CLOUD-SECRET-VAULT #41793) pins register
  // to the fixture's backend id — so the slot boundary is proven with the same provider, not a cross-door write.
  const secondFree = await f.vault.register(f.bob, { provider: 'gcp', purposes: ['cloud.deploy'], value: 'slot-2' });
  expect(secondFree.state).toBe('active');

  // 2) Slot boundary: 3rd slot on free tier refused with CLOUD_VAULT_QUOTA before remote write.
  const writesBeforeQuota = f.calls.set;
  await expect(f.vault.register(f.bob, { provider: 'gcp', purposes: ['cloud.deploy'], value: 'slot-3' }))
    .rejects.toThrow('CLOUD_VAULT_QUOTA');
  expect(f.calls.set).toBe(writesBeforeQuota);

  // 3) Monthly cost/ops boundary: 2 registers used 2 ops; 3rd op (use) succeeds, 4th op is refused with CLOUD_VAULT_COST_LIMIT.
  expect(await f.vault.use(f.bob, secondFree.id, 'cloud.deploy', async (v) => v)).toBe('slot-2');
  const getsBeforeCost = f.calls.get;
  await expect(f.vault.use(f.bob, secondFree.id, 'cloud.deploy', async (v) => v))
    .rejects.toThrow('CLOUD_VAULT_COST_LIMIT');
  expect(f.calls.get).toBe(getsBeforeCost);

  // 4) Next UTC month resets monthly ops allowance cleanly.
  f.advance(31 * 24 * 60 * 60 * 1000);
  const nextMonthBob: TrustedVaultPrincipal = { memberId: f.bob.memberId, sessionExpiresAt: '2026-12-31T00:00:00Z' };
  expect(await f.vault.use(nextMonthBob, secondFree.id, 'cloud.deploy', async (v) => v)).toBe('slot-2');

  // 5) Paid (advanced) tier still accepts larger values (>2048 up to 8192) and up to 5 slots.
  const paidAlice: TrustedVaultPrincipal = { memberId: f.alice.memberId, sessionExpiresAt: '2026-12-31T00:00:00Z' };
  const paidItem = await f.vault.register(paidAlice, { provider: 'gcp', purposes: ['cloud.deploy'], value: overFreePayload });
  expect(paidItem.state).toBe('active');
});

test('provider/backend mismatch is rejected before any SQLite or backend write', async () => {
  const gcpFixture = fixture('gcp');
  await expect(
    gcpFixture.vault.register(gcpFixture.alice, { provider: 'aws', purposes: ['cloud.deploy'], value: 'CANARY-mismatch-aws' }),
  ).rejects.toThrow('CLOUD_VAULT_PROVIDER_MISMATCH');
  expect(gcpFixture.calls.set).toBe(0);
  expect(gcpFixture.values.size).toBe(0);
  expect(gcpFixture.vault.list(gcpFixture.alice)).toEqual([]);
  const db = new Database(gcpFixture.vaultPath, { readonly: true });
  cleanup.push(() => db.close());
  expect((db.query('SELECT COUNT(*) AS n FROM vault_secrets').get() as { n: number }).n).toBe(0);
  expect((db.query('SELECT COUNT(*) AS n FROM vault_audit').get() as { n: number }).n).toBe(0);

  const awsFixture = fixture('aws');
  await expect(
    awsFixture.vault.register(awsFixture.alice, { provider: 'gcp', purposes: ['cloud.deploy'], value: 'CANARY-mismatch-gcp' }),
  ).rejects.toThrow('CLOUD_VAULT_PROVIDER_MISMATCH');
  const created = await awsFixture.vault.register(awsFixture.alice, {
    provider: 'aws',
    purposes: ['cloud.deploy'],
    value: 'CANARY-match-aws',
  });
  expect(created.provider).toBe('aws');

  const wrongBackendVault = createCloudSecretVault({
    dbPath: awsFixture.vaultPath,
    backend: gcpFixture.backend,
    memberStore: awsFixture.memberStore,
    now: () => new Date('2026-11-13T00:00:00Z'),
    isPrincipalActive: () => true,
  });
  cleanup.unshift(() => wrongBackendVault.close());
  const gcpGetsBefore = gcpFixture.calls.get;
  const gcpSetsBefore = gcpFixture.calls.set;
  await expect(
    wrongBackendVault.use(awsFixture.alice, created.id, 'cloud.deploy', async value => value),
  ).rejects.toThrow('CLOUD_VAULT_PROVIDER_MISMATCH');
  await expect(
    wrongBackendVault.rotate(awsFixture.alice, created.id, 'CANARY-rotated'),
  ).rejects.toThrow('CLOUD_VAULT_PROVIDER_MISMATCH');
  expect(gcpFixture.calls.get).toBe(gcpGetsBefore);
  expect(gcpFixture.calls.set).toBe(gcpSetsBefore);
});

test('isolation receipt: same paid member re-read after reopen, cross-member reject, post-revoke reject, and zero plaintext in responses/errors/ledger/SQLite bytes', async () => {
  const f = fixture('gcp');
  const canary = 'CANARY-VAULT-PLAINTEXT-9f4e2a1b-no-leak';
  const capturedErrors: string[] = [];
  const captureRejection = async (op: Promise<unknown>, expectedCode: string): Promise<void> => {
    try {
      await op;
      throw new Error(`expected rejection ${expectedCode}`);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      capturedErrors.push(message);
      expect(message).toContain(expectedCode);
    }
  };

  // 1) Store as paid member alice
  const stored = await f.vault.register(f.alice, {
    provider: 'gcp',
    purposes: ['cloud.deploy'],
    value: canary,
  });
  expect(stored).toMatchObject({ provider: 'gcp', generation: 1, state: 'active' });

  // 2) Same paid member re-read after full vault reopen
  f.reopen();
  const listedAlice = f.vault.list(f.alice);
  expect(listedAlice).toHaveLength(1);
  expect(listedAlice[0]?.id).toBe(stored.id);
  const rereadOk = await f.vault.use(f.alice, stored.id, 'cloud.deploy', async value => value === canary);
  expect(rereadOk).toBe(true);

  // 3) Cross-member rejection (both free bob and paid bob) with 0 remote reads/writes/deletes
  await captureRejection(f.vault.use(f.bob, stored.id, 'cloud.deploy', async () => 'bad'), 'CLOUD_VAULT_PLAN_DENIED');
  f.memberStore.assignPlan(f.bob.memberId, 'advanced');
  const callsBeforeBob = { ...f.calls };
  expect(f.vault.list(f.bob)).toEqual([]);
  await captureRejection(f.vault.use(f.bob, stored.id, 'cloud.deploy', async () => 'bad'), 'CLOUD_VAULT_NOT_FOUND');
  await captureRejection(f.vault.rotate(f.bob, stored.id, 'bob-override'), 'CLOUD_VAULT_NOT_FOUND');
  await captureRejection(f.vault.revoke(f.bob, stored.id), 'CLOUD_VAULT_NOT_FOUND');
  try {
    f.vault.auditEvents(f.bob, stored.id);
    throw new Error('expected bob auditEvents rejection');
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    capturedErrors.push(message);
    expect(message).toContain('CLOUD_VAULT_NOT_FOUND');
  }
  expect(f.calls).toEqual(callsBeforeBob);

  // 4) Revoke and verify post-revoke rejection (including after reopen)
  const revoked = await f.vault.revoke(f.alice, stored.id);
  expect(f.values.size).toBe(0);
  f.reopen();
  expect(f.vault.list(f.alice)).toEqual([]);
  await captureRejection(f.vault.use(f.alice, stored.id, 'cloud.deploy', async () => 'bad'), 'CLOUD_VAULT_NOT_FOUND');
  await captureRejection(f.vault.rotate(f.alice, stored.id, 'after-revoke'), 'CLOUD_VAULT_NOT_FOUND');

  // 5) Zero plaintext across responses, errors, audit/SQLite tables, and raw on-disk SQLite/WAL bytes
  const auditTrail = f.vault.auditEvents(f.alice, stored.id);
  expect(auditTrail).toEqual(['register-pending', 'registered', 'use-authorized', 'revoked-local', 'remote-deleted']);
  const responseBlob = JSON.stringify({ stored, listedAlice, revoked, auditTrail, capturedErrors });
  expect(responseBlob).not.toContain(canary);

  const inspectDb = new Database(f.vaultPath);
  cleanup.push(() => inspectDb.close());
  const tableDump = JSON.stringify({
    secrets: inspectDb.query('SELECT * FROM vault_secrets').all(),
    cleanup: inspectDb.query('SELECT * FROM vault_cleanup').all(),
    audit: inspectDb.query('SELECT * FROM vault_audit').all(),
  });
  expect(tableDump).not.toContain(canary);

  for (const suffix of ['', '-wal', '-shm']) {
    const path = `${f.vaultPath}${suffix}`;
    if (existsSync(path)) {
      const raw = readFileSync(path);
      expect(raw.includes(Buffer.from(canary, 'utf8'))).toBe(false);
    }
  }
  inspectDb.exec('PRAGMA wal_checkpoint(TRUNCATE)');
  expect(readFileSync(f.vaultPath).includes(Buffer.from(canary, 'utf8'))).toBe(false);
});

test('shared secrets/index.ts door refuses direct member-vault/* access and hides member-vault/* from shared listing', async () => {
  const memberKey = 'member-vault/secret-isolated-1/v1';
  const backing = new Map<string, string>([
    [memberKey, 'CANARY-member-only-value'],
    ['SHARED_PUBLIC_SLOT', 'shared-ok'],
  ]);
  const memberCalls = { get: 0, set: 0, delete: 0 };
  const fakeBackend: SecretBackend = {
    id: 'gcp',
    async get(key) {
      if (key.startsWith('member-vault/')) memberCalls.get++;
      return backing.get(key);
    },
    async set(key, value) {
      if (key.startsWith('member-vault/')) memberCalls.set++;
      backing.set(key, value);
    },
    async delete(key) {
      if (key.startsWith('member-vault/')) memberCalls.delete++;
      return backing.delete(key);
    },
    async list() { return [...backing.keys()]; },
    async isAvailable() { return { ok: true }; },
    syncReadable: {
      getSync(key) {
        if (key.startsWith('member-vault/')) memberCalls.get++;
        return backing.get(key);
      },
      listSync() { return [...backing.keys()]; },
    },
  };

  try {
    resetBackendRegistry();
    await expect(importSecretBatchAsync({ [memberKey]: 'forged' }, false))
      .rejects.toThrow('ELANOUS_MEMBER_VAULT_IMPORT_UNSUPPORTED');

    registerBackend(fakeBackend);
    useBackend('gcp');

    await expect(getSecretAsync(memberKey)).rejects.toThrow('ELANOUS_MEMBER_VAULT_SERVICE_REQUIRED');
    await expect(setSecretAsync(memberKey, 'forged')).rejects.toThrow('ELANOUS_MEMBER_VAULT_SERVICE_REQUIRED');
    await expect(deleteSecretAsync(memberKey)).rejects.toThrow('ELANOUS_MEMBER_VAULT_SERVICE_REQUIRED');
    expect(await listSecretIdsAsync()).toEqual(['SHARED_PUBLIC_SLOT']);
    expect(await getSecretAsync('SHARED_PUBLIC_SLOT')).toBe('shared-ok');

    expect(() => getSecret(memberKey)).toThrow('ELANOUS_MEMBER_VAULT_SERVICE_REQUIRED');
    expect(() => setSecret(memberKey, 'forged')).toThrow('ELANOUS_MEMBER_VAULT_SERVICE_REQUIRED');
    expect(() => deleteSecret(memberKey)).toThrow('ELANOUS_MEMBER_VAULT_SERVICE_REQUIRED');
    expect(listSecretIds()).toEqual(['SHARED_PUBLIC_SLOT']);
    expect(getSecret('SHARED_PUBLIC_SLOT')).toBe('shared-ok');

    expect(memberCalls).toEqual({ get: 0, set: 0, delete: 0 });
  } finally {
    resetBackendRegistry();
  }
});

// DESKTOP-SECRET-VAULT-1 · done-when: stored login and secret values (spaces, unicode) stay unchanged and retrievable after reopening the vault.
test('DESKTOP-SECRET-VAULT-1: member login and secret values with spaces and unicode round-trip unchanged through a vault reopen', async () => {
  const f = fixture();
  const loginValue = '비밀 로그인 값 pass word  ünïcödé 🔐';
  const secretValue = '한 줄 그리고  two  spaces';
  const loginItem = await f.vault.register(f.alice, { provider: 'gcp', purposes: ['cloud.login'], value: loginValue });
  const secretItem = await f.vault.register(f.alice, { provider: 'gcp', purposes: ['cloud.secret'], value: secretValue });
  expect(loginItem.state).toBe('active');
  expect(secretItem.state).toBe('active');

  f.reopen(); // full close + reopen against the same dbPath and backend

  const loginBack = await f.vault.use(f.alice, loginItem.id, 'cloud.login', async value => value);
  const secretBack = await f.vault.use(f.alice, secretItem.id, 'cloud.secret', async value => value);
  expect(loginBack).toBe(loginValue);
  expect(secretBack).toBe(secretValue);
  expect(f.values.get(`member-vault/${loginItem.id}/v1`)).toBe(loginValue);
  expect(f.values.get(`member-vault/${secretItem.id}/v1`)).toBe(secretValue);
  expect(f.vault.list(f.alice).map(x => x.id).sort()).toEqual([loginItem.id, secretItem.id].sort());
});

test('revoked session cannot receive rotation metadata after an in-flight sync', async () => {
  const f = fixture();
  const item = await f.vault.register(f.alice, { provider: 'gcp', purposes: ['cloud.deploy'], value: 'initial' });
  const originalDelete = f.backend.delete.bind(f.backend);
  let entered!: () => void;
  let release!: () => void;
  const started = new Promise<void>(resolve => { entered = resolve; });
  const proceed = new Promise<void>(resolve => { release = resolve; });
  f.backend.delete = async key => { entered(); await proceed; return originalDelete(key); };
  const rotation = f.vault.rotate(f.alice, item.id, 'updated');
  await started;
  f.revokeSession(f.alice.memberId);
  release();
  await expect(rotation).rejects.toThrow('CLOUD_VAULT_SESSION_DENIED');
  await expect(f.vault.use(f.alice, item.id, 'cloud.deploy', async value => value)).rejects.toThrow('CLOUD_VAULT_SESSION_DENIED');
});

test('replacement after loss of the last device remains pending until approval', () => {
  const db = new Database(':memory:');
  try {
    const devices = createMemberDeviceStore(db);
    const input = { pubkeyFpr: 'first-device', name: 'First', platform: 'desktop', appVersion: 'test' };
    const limits = { devicesMax: Number.MAX_SAFE_INTEGER };
    const first = devices.bind('member', input, limits);
    if (first.outcome !== 'bound') throw new Error('first device was not bound');
    expect(first.device.status).toBe('approved');
    devices.revoke(first.device.deviceId);
    const replacement = devices.bind('member', { ...input, pubkeyFpr: 'replacement' }, limits);
    if (replacement.outcome !== 'bound') throw new Error('replacement device was not bound');
    expect(replacement.device.status).toBe('pending');
    expect(devices.approve(replacement.device.deviceId, 'recovery')?.status).toBe('approved');
  } finally { db.close(); }
});


test('client backup rejects mismatched device keys and revocation while sealing', async () => {
  const db = new Database(':memory:');
  try {
    const devices = createMemberDeviceStore(db);
    const key = await createBackupRecoveryKeyPair();
    const other = await createBackupRecoveryKeyPair();
    const recovery = await createBackupRecoveryKeyPair();
    const sender = await createBackupSenderKeyPair();
    const bound = devices.bind('member', { pubkeyFpr: createHash('sha256').update(key.publicKey).digest('hex'),
      name: 'device', platform: 'desktop', appVersion: 'test' }, { devicesMax: 2 });
    if (bound.outcome !== 'bound') throw new Error('device binding failed');
    const input = { memberId: 'member', devices, publicKeyForDevice: () => key.publicKey,
      plaintext: new TextEncoder().encode('synthetic'), recoveryPublicKey: recovery.publicKey, sender };
    await expect(encryptApprovedDeviceBackup({ ...input, publicKeyForDevice: () => other.publicKey })).rejects.toThrow('BACKUP_DEVICE_DENIED');
    await expect(encryptApprovedDeviceBackup({ ...input, publicKeyForDevice: () => undefined })).rejects.toThrow('BACKUP_DEVICE_DENIED');
    const mutablePublic = new Uint8Array(key.publicKey);
    const immutable = encryptApprovedDeviceBackup({ ...input, publicKeyForDevice: () => mutablePublic });
    mutablePublic.fill(0);
    const sealed = await immutable;
    expect(await decryptMemberBackup(sealed, key, { id: sealed.id, minGeneration: sealed.generation,
      trustedSenderPublicKey: sender.publicKey })).toEqual(input.plaintext);
    const pending = encryptApprovedDeviceBackup(input);
    devices.revoke(bound.device.deviceId);
    await expect(pending).rejects.toThrow('BACKUP_DEVICE_CHANGED');
    const rotated = await encryptApprovedDeviceBackup(input);
    expect(rotated.recipients).toBeUndefined();
  } finally { db.close(); }
});

test('slot backup uses member authentication and recovery on a new machine', async () => {
  const dir = mkdtempSync(join(process.cwd(), '.cloud-vault-backup-'));
  const store = createMemberStore({ path: join(dir, 'members.sqlite') });
  const dbPath = join(dir, 'backup.sqlite');
  const now = new Date('2026-11-13T00:00:00Z');
  const api = createMemberCloudBackupApi({ dbPath, memberStore: store, now: () => now });
  cleanup.push(() => { api.close(); store.close(); rmSync(dir, { recursive: true, force: true }); });
  const member = store.register({ sub: 'backup-member', email: 'backup@example.test', emailVerified: true, name: 'backup' },
    { consents: { privacy: 'v1', terms: 'v1' } });
  store.provisionPlan({ plan: 'free', entitlements: { 'backup.sync': true,
    'backup.maxSyncBytes': 268435456, 'backup.maxGenerations': 64, 'backup.dataKinds': ['secrets'] } });
  store.assignPlan(member.id, 'free');
  const token = store.createSession(member.id, '2026-11-14T00:00:00Z').token;
  const base = 'https://backup.example.test/v1/members/secret-backups';
  const call = (url: string, init: RequestInit = {}) => api.handle(new Request(url, init)) as Promise<Response>;
  const cookie = `__Host-elanous_member_session=${token}`;
  const transport = {
    async put(envelope: unknown) {
      const response = await call(base, { method: 'POST', headers: { cookie, 'if-match': '"0"', 'idempotency-key': 'slot-1' }, body: JSON.stringify(envelope) });
      expect(response.status).toBe(201);
    },
    async get(id: string) {
      const response = await call(`${base}/${id}`, { headers: { cookie } });
      expect(response.status).toBe(200);
      return (await response.json() as { backup: unknown }).backup;
    },
  };
  const recovery = await createBackupRecoveryKeyPair();
  const wrong = await createBackupRecoveryKeyPair();
  const sender = await createBackupSenderKeyPair();
  const value = 'synthetic-cloud-slot-secret';
  const receipt = await backupCloudSlot({ value, recoveryPublicKey: recovery.publicKey, sender, transport });
  const db = new Database(dbPath);
  const stored = (db.query('SELECT envelope FROM member_backup').get() as { envelope: string }).envelope;
  db.close();
  expect(stored).not.toContain(value);
  expect(stored).not.toContain(Buffer.from(recovery.secretKey).toString('base64'));
  expect((await call(`${base}/${receipt.id}`)).status).toBe(401);
  const expected = { id: receipt.id, minGeneration: receipt.generation, trustedSenderPublicKey: sender.publicKey };
  expect(await restoreCloudSlot({ recovery, expected, transport })).toBe(value);
  await expect(restoreCloudSlot({ recovery: wrong, expected, transport })).rejects.toThrow();
  const tampered = JSON.parse(stored);
  tampered.sealedKey = tampered.sealedKey.replace(/^./, tampered.sealedKey[0] === 'A' ? 'B' : 'A');
  await expect(restoreCloudSlot({ recovery, expected, transport: { ...transport, async get() { return tampered; } } })).rejects.toThrow();
});
