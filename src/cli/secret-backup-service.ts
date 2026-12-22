/** Member-scoped, client-encrypted static-secret backup. The Nexus API only sees signed ciphertext. */
import { syncParentDirectory } from '../platform/durable-dir.js';
import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import { chmodSync, closeSync, existsSync, fstatSync, fsyncSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { constants } from 'node:fs';
import { createBackupRecoveryKeyPair, createBackupSenderKeyPair, decryptMemberBackup, encryptMemberBackup,
  MAX_BACKUP_WIRE_BYTES, type EncryptedMemberBackup } from '../nexus/members/cloud-backup-e2e.js';
import { openToOthers } from '../platform/private-mode.js';
import { dpapiBackupSnapshot } from '../nexus/config/secrets/file-backend.js';
import { currentBackendId, getSecretAsync, importSecretBatchAsync, listSecretIdsAsync } from '../nexus/config/secrets/index.js';
import { assertDistinctMigrationStaticIds, isExportableMigrationStaticId } from './credentials-migration-bundle.js';
import { elanousStateRoot } from '../autopilot/state-paths.js';
import { organizationBackupHeaders, organizationBackupTransport, resolveOrganizationBackup } from './secret-backup-gcs.js';
import { acquireLockAsync } from '../storage/file-lock.js';

interface BackupIdentity {
  version: 1;
  id: string;
  generation: number;
  organizationScope?: string;
  restoreRequired?: boolean;
  recoveryPublicKey: string;
  recoverySecretKey: string;
  senderPublicKey: string;
  senderSecretKey: string;
}

export interface SecretBackupDeps {
  fetch?: typeof fetch;
  output?: { error: (line: string) => void };
  organizationHeaders?: typeof organizationBackupHeaders;
  stateDir?: string;
  listSecrets?: () => Promise<string[]>;
  getSecret?: (id: string) => Promise<string | undefined>;
  importSecrets?: typeof importSecretBatchAsync;
  /** Test-universe override; production uses the fixed whole-request ceiling. */
  timeoutMs?: number;
  /** Synthetic fault injection for the identity durability boundary. */
  fsyncIdentity?: (fd: number) => void;
  /** Synthetic cross-process lock-order observer. */
  onIdentityLockWait?: () => void;
  /** Clock for recovery drill audit records. */
  now?: () => Date;
}

export interface SecretBackupOptions {
  baseUrl: string;
  sessionFile?: string;
  identityFile: string;
  machineIdentity?: boolean;
  recoveryKey?: string;
}

const idPattern = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const endpoint = '/v1/members/secret-backups';
// Source: #36826 untrusted E2E storage boundary; these transport bounds are not free-tier quotas.
const REQUEST_TIMEOUT_MS = 15_000;
const MAX_RESPONSE_BYTES = MAX_BACKUP_WIRE_BYTES + 1024;
const encode = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64');
function decode(value: unknown, length: number): Uint8Array {
  if (typeof value !== 'string' || value.length > 128) throw new Error('BACKUP_IDENTITY_INVALID');
  const bytes = new Uint8Array(Buffer.from(value, 'base64'));
  if (bytes.length !== length || encode(bytes) !== value) throw new Error('BACKUP_IDENTITY_INVALID');
  return bytes;
}
export function privateText(path: string): string {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const stat = fstatSync(fd);
    const uid = process.getuid?.();
    if (!stat.isFile() || openToOthers(stat.mode) || (uid !== undefined && stat.uid !== uid))
      throw new Error('BACKUP_PRIVATE_FILE_REQUIRED');
    return readFileSync(fd, 'utf8');
  } finally { closeSync(fd); }
}
export function readBackupDrillDigest(path: string): string {
  const digest = privateText(path).trim();
  if (!/^[a-f0-9]{64}$/.test(digest)) throw new Error('BACKUP_DRILL_DIGEST_INVALID');
  return digest;
}
function readIdentity(path: string, organizationScope?: string): BackupIdentity {
  const value = JSON.parse(privateText(path)) as Record<string, unknown>;
  if (value.version !== 1 || typeof value.id !== 'string' || !idPattern.test(value.id)
    || !Number.isSafeInteger(value.generation) || (value.generation as number) < 0) throw new Error('BACKUP_IDENTITY_INVALID');
  if (value.organizationScope !== organizationScope) throw new Error('BACKUP_IDENTITY_SCOPE_MISMATCH');
  decode(value.recoveryPublicKey, 32); decode(value.recoverySecretKey, 32);
  decode(value.senderPublicKey, 32); decode(value.senderSecretKey, 64);
  return value as unknown as BackupIdentity;
}
function writeIdentity(path: string, value: BackupIdentity, sync: (fd: number) => void = fsyncSync): void {
  if (existsSync(path)) {
    const prior = readIdentity(path, value.organizationScope);
    if (prior.id !== value.id || prior.recoveryPublicKey !== value.recoveryPublicKey
      || prior.senderPublicKey !== value.senderPublicKey || prior.generation > value.generation)
      throw new Error('BACKUP_IDENTITY_CHANGED');
  }
  writeBackupPrivate(path, JSON.stringify(value), sync);
}
export function writeBackupPrivate(path: string, text: string, sync = fsyncSync): void {
  const temporary = `${path}.${randomUUID()}.tmp`;
  try {
    const fd = openSync(temporary, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL, 0o600);
    try { writeFileSync(fd, text); sync(fd); } finally { closeSync(fd); }
    chmodSync(temporary, 0o600);
    renameSync(temporary, path);
    syncParentDirectory(path, { fsync: sync });
  }
  finally { if (existsSync(temporary)) unlinkSync(temporary); }
}
function readDurableIdentity(path: string, scope?: string, sync: (fd: number) => void = fsyncSync): BackupIdentity {
  const identity = readIdentity(path, scope);
  // A previous rename may have succeeded while its directory fsync failed. Re-establish
  // both durability edges before relying on the identity for any upload or restore.
  const fd = openSync(path, (process.platform === 'win32' ? constants.O_RDWR : constants.O_RDONLY) | constants.O_NOFOLLOW);
  try { sync(fd); } finally { closeSync(fd); }
  syncParentDirectory(path, { fsync: sync });
  return identity;
}
async function withIdentityLock<T>(path: string, deps: SecretBackupDeps, action: (assertHeld: () => void) => Promise<T>): Promise<T> {
  const lock = await acquireLockAsync(`${path}.lock`, { breakDeadHolder: true,
    onWait: () => deps.onIdentityLockWait?.() });
  const assertHeld = () => { if (!lock.stillHeld()) throw new Error('BACKUP_IDENTITY_LOCK_LOST'); };
  try { return await action(assertHeld); } finally { lock.release(); }
}
async function identityForPush(path: string, assertHeld: () => void, scope?: string, sync?: (fd: number) => void): Promise<BackupIdentity> {
  if (existsSync(path)) return readDurableIdentity(path, scope, sync);
  const [recovery, sender] = await Promise.all([createBackupRecoveryKeyPair(), createBackupSenderKeyPair()]);
  const value: BackupIdentity = { version: 1, id: randomUUID(), generation: 0, ...(scope ? { organizationScope: scope } : {}),
    recoveryPublicKey: encode(recovery.publicKey), recoverySecretKey: encode(recovery.secretKey),
    senderPublicKey: encode(sender.publicKey), senderSecretKey: encode(sender.privateKey) };
  assertHeld();
  writeIdentity(path, value, sync); // The sender pin is durable before any upload.
  return value;
}
// Compact enough for the desktop recovery card. The sender pin and generation travel with the keys.
export function recoveryText(path: string): string {
  const v = readIdentity(path);
  const body = ['ELN1-' + v.id, v.generation, v.recoveryPublicKey, v.recoverySecretKey, v.senderPublicKey, v.senderSecretKey].join('.');
  return body + '.' + createHash('sha256').update(body).digest('base64url');
}
function recoveredIdentity(text: string): BackupIdentity {
  const parts = text.split('.');
  const checksum = parts.pop();
  const [prefix, gen, rp, rs, sp, ss] = parts;
  const id = prefix?.slice('ELN1-'.length);
  try {
    if (prefix?.startsWith('ELN1-') && parts.length === 6 && id && idPattern.test(id) && Number.isSafeInteger(Number(gen))
      && Number(gen) > 0 && checksum === createHash('sha256').update(parts.join('.')).digest('base64url')) {
      return { version: 1, id, generation: Number(gen), recoveryPublicKey: encode(decode(rp, 32)),
        recoverySecretKey: encode(decode(rs, 32)), senderPublicKey: encode(decode(sp, 32)), senderSecretKey: encode(decode(ss, 64)) };
    }
  } catch { /* malformed field */ }
  throw new Error('BACKUP_RECOVERY_KEY_INVALID');
}
function requestContext(options: SecretBackupOptions, deps: SecretBackupDeps) {
  const url = new URL(options.baseUrl);
  const organization = url.protocol === 'gs:' ? resolveOrganizationBackup(url, deps.stateDir ?? elanousStateRoot()) : undefined;
  if (!organization && ((url.protocol !== 'https:' && !(url.protocol === 'http:' && url.hostname === 'localhost'))
    || url.username || url.password || url.pathname !== '/' || url.search || url.hash)) throw new Error('BACKUP_URL_INVALID');
  const session = !organization && options.sessionFile ? privateText(options.sessionFile).trim() : undefined;
  if (!organization && (!session || /[\s;\r\n]/.test(session))) throw new Error('BACKUP_SESSION_INVALID');
  const client = deps.fetch ?? fetch;
  const gcs = organization && organizationBackupTransport(organization, client, deps.organizationHeaders ?? organizationBackupHeaders);
  const timeoutMs = deps.timeoutMs ?? REQUEST_TIMEOUT_MS;
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > REQUEST_TIMEOUT_MS)
    throw new Error('BACKUP_TIMEOUT_INVALID');
  const call = async (path: string, init: RequestInit = {}, id?: string): Promise<{ ok: boolean; status: number; value: unknown }> => {
    const controller = new AbortController();
    const abort = () => controller.abort();
    if (init.signal?.aborted) abort();
    else init.signal?.addEventListener('abort', abort, { once: true });
    const timer = setTimeout(abort, timeoutMs);
    const aborted = new Promise<never>((_, reject) => {
      const fail = () => reject(new Error('BACKUP_TIMEOUT'));
      if (controller.signal.aborted) fail();
      else controller.signal.addEventListener('abort', fail, { once: true });
    });
    try {
      const request = gcs && id ? gcs(id, { ...init, signal: controller.signal }) : client(new URL(path, url), {
        ...init, signal: controller.signal, redirect: 'error',
        headers: { cookie: `__Host-elanous_member_session=${encodeURIComponent(session ?? '')}`,
          ...(init.headers as Record<string, string> | undefined) },
      });
      const response = await Promise.race([request, aborted]);
      const declared = Number(response.headers.get('content-length'));
      if (Number.isFinite(declared) && declared > MAX_RESPONSE_BYTES) throw new Error('BACKUP_RESPONSE_TOO_LARGE');
      const reader = response.body?.getReader();
      if (!reader) throw new Error('BACKUP_RESPONSE_INVALID');
      const chunks: Uint8Array[] = [];
      let size = 0;
      let completed = false;
      try {
        while (true) {
          const { done, value } = await Promise.race([reader.read(), aborted]);
          if (done) { completed = true; break; }
          size += value.length;
          if (size > MAX_RESPONSE_BYTES) throw new Error('BACKUP_RESPONSE_TOO_LARGE');
          chunks.push(value);
        }
      } finally {
        if (!completed) void reader.cancel().catch(() => {});
        try { reader.releaseLock(); } catch { /* aborted read may still hold the lock */ }
      }
      const raw = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks));
      return { ok: response.ok, status: response.status, value: gcs && response.ok && (!init.method || init.method === 'GET')
        ? { backup: JSON.parse(raw) as unknown } : JSON.parse(raw) as unknown };
    } finally {
      clearTimeout(timer);
      init.signal?.removeEventListener('abort', abort);
      controller.abort();
    }
  };
  return { call, organization };
}
function keys(identity: BackupIdentity) {
  return { recovery: { publicKey: decode(identity.recoveryPublicKey, 32), secretKey: decode(identity.recoverySecretKey, 32) },
    sender: { publicKey: decode(identity.senderPublicKey, 32), privateKey: decode(identity.senderSecretKey, 64) } };
}
function signedBackup(value: unknown): EncryptedMemberBackup {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('BACKUP_RESPONSE_INVALID');
  const backup = (value as { backup?: unknown }).backup;
  if (!backup || typeof backup !== 'object' || Array.isArray(backup)) throw new Error('BACKUP_RESPONSE_INVALID');
  return backup as EncryptedMemberBackup;
}
function safeFailureSuffix(status: number, value: unknown): string {
  const parts: string[] = [];
  if (Number.isInteger(status) && status > 0) parts.push(String(status));
  if (value && typeof value === 'object') {
    const rec = value as { error?: unknown; quota?: { reason?: unknown } };
    if (typeof rec.error === 'string' && /^[a-z0-9-]+$/.test(rec.error)) parts.push(rec.error);
    if (typeof rec.quota?.reason === 'string' && /^[a-z0-9-]+$/.test(rec.quota.reason)) parts.push(rec.quota.reason);
  }
  return parts.length > 0 ? `:${parts.join(':')}` : '';
}

async function readCurrent(call: ReturnType<typeof requestContext>['call'], identity: BackupIdentity): Promise<{
  backup: EncryptedMemberBackup; plaintext: Uint8Array;
} | null> {
  const response = await call(`${endpoint}/${identity.id}`, {}, identity.id);
  if (response.status === 404) {
    if (identity.generation > 0) throw new Error('BACKUP_RECOVERY_DENIED');
    return null;
  }
  if (!response.ok) throw new Error(`BACKUP_REMOTE_UNAVAILABLE${safeFailureSuffix(response.status, response.value)}`);
  const backup = signedBackup(response.value);
  const { recovery, sender } = keys(identity);
  const plaintext = await decryptMemberBackup(backup, recovery,
    { id: identity.id, minGeneration: Math.max(1, identity.generation), trustedSenderPublicKey: sender.publicKey });
  return { backup, plaintext };
}

/** Verify a recovery without importing secrets into the local vault. */
export async function drillSecretBackup(
  options: SecretBackupOptions & { ledgerFile: string; expectedDigest: string },
  deps: SecretBackupDeps = {},
): Promise<{ status: 'ok'; generation: number }> {
  if (!/^[a-f0-9]{64}$/.test(options.expectedDigest)) throw new Error('BACKUP_DRILL_DIGEST_INVALID');
  return withIdentityLock(options.identityFile, deps, async assertHeld => {
    const transport = deps.fetch ?? fetch;
    const drillFetch = (async (...args: Parameters<typeof fetch>) => {
      try { return await transport(...args); }
      catch { throw new Error('BACKUP_REMOTE_UNAVAILABLE'); }
    }) as typeof fetch;
    const { call, organization } = requestContext(options, { ...deps, fetch: drillFetch });
    const identity = readDurableIdentity(options.identityFile, organization?.ref, deps.fsyncIdentity);
    const current = await readCurrent(call, identity);
    if (!current) throw new Error('BACKUP_DRILL_MISSING');
    try {
      const actual = createHash('sha256').update(current.plaintext).digest();
      if (!timingSafeEqual(actual, Buffer.from(options.expectedDigest, 'hex'))) throw new Error('BACKUP_DRILL_MISMATCH');
      assertHeld();
      const result = { status: 'ok' as const, generation: current.backup.generation };
      const at = (deps.now ?? (() => new Date()))().toISOString();
      const fd = openSync(options.ledgerFile, constants.O_WRONLY | constants.O_APPEND | constants.O_CREAT | constants.O_NOFOLLOW | constants.O_NONBLOCK, 0o600);
      try {
        const stat = fstatSync(fd);
        const uid = process.getuid?.();
        if (!stat.isFile() || (stat.mode & 0o077) !== 0 || (uid !== undefined && stat.uid !== uid))
          throw new Error('BACKUP_PRIVATE_FILE_REQUIRED');
        writeFileSync(fd, `${JSON.stringify({ action: 'drill', at, ...result })}\n`);
        fsyncSync(fd);
      } finally { closeSync(fd); }
      syncParentDirectory(options.ledgerFile);
      return result;
    } finally { current.plaintext.fill(0); }
  });
}

export async function pushSecretBackup(options: SecretBackupOptions, deps: SecretBackupDeps = {}): Promise<{ id: string; generation: number }> {
  return withIdentityLock(options.identityFile, deps, assertHeld => pushSecretBackupLocked(options, deps, assertHeld));
}
async function pushSecretBackupLocked(options: SecretBackupOptions, deps: SecretBackupDeps, assertHeld: () => void): Promise<{ id: string; generation: number }> {
  const { call, organization } = requestContext(options, deps);
  const newIdentity = () => identityForPush(options.identityFile, assertHeld, organization?.ref, deps.fsyncIdentity);
  let identity = existsSync(options.identityFile) ? await newIdentity() : undefined;
  const snapshot = !organization && !deps.listSecrets && !deps.getSecret && currentBackendId() === 'file'
    ? dpapiBackupSnapshot(isExportableMigrationStaticId, id => {
      (deps.output ?? console).error(`BACKUP_DPAPI_DECRYPT_FAILED\t${id}`);
    }) : undefined;
  const ids = organization?.names ?? (snapshot ? Object.keys(snapshot.entries)
    : (await (deps.listSecrets ?? listSecretIdsAsync)()).filter(isExportableMigrationStaticId)).sort();
  if (ids.some(id => !isExportableMigrationStaticId(id))) throw new Error('BACKUP_CONTENT_INVALID');
  if (!ids.length) throw new Error('BACKUP_EMPTY');
  assertDistinctMigrationStaticIds(ids);
  const entries: Record<string, string> = {};
  for (const id of ids) {
    const value = snapshot ? snapshot.entries[id] : await (deps.getSecret ?? getSecretAsync)(id);
    if (value === undefined) throw new Error('BACKUP_LISTED_SECRET_MISSING');
    if (!value) throw new Error('BACKUP_CONTENT_INVALID');
    entries[id] = value;
  }
  if (!Object.keys(entries).length) throw new Error('BACKUP_EMPTY');
  // Created only once there is something to upload: an identity left by an empty push would hide a backup made on another machine.
  identity ??= await newIdentity();
  const plaintext = new TextEncoder().encode(JSON.stringify({ version: 1, entries }));
  let current: Awaited<ReturnType<typeof readCurrent>> = null;
  try {
    // A POST may have committed before its response was lost. Always inspect the remote slot,
    // even while the local anchor is zero; only the locally pinned sender may reconcile it.
    current = await readCurrent(call, identity);
    const observedHigher = !!current && current.backup.generation > identity.generation;
    if (current && (observedHigher || identity.restoreRequired)) {
      // Advancing the rollback floor must not authorize a stale retry to overwrite the winner.
      const same = current.plaintext.length === plaintext.length
        && current.plaintext.every((byte, index) => byte === plaintext[index]);
      assertHeld();
      identity = { ...identity, generation: current.backup.generation, restoreRequired: !organization && !same || undefined };
      writeIdentity(options.identityFile, identity, deps.fsyncIdentity);
      if (identity.restoreRequired) throw new Error('BACKUP_NEWER_REMOTE');
      if (same) {
        snapshot?.confirm();
        return { id: identity.id, generation: current.backup.generation };
      }
    }
    const generation = (current?.backup.generation ?? 0) + 1;
    const envelope = await encryptMemberBackup(plaintext, keys(identity).recovery.publicKey, keys(identity).sender,
      { id: identity.id, generation, dataKind: 'secrets' });
    assertHeld();
    const response = await call(current ? `${endpoint}/${identity.id}` : endpoint, {
      method: current ? 'PUT' : 'POST',
      headers: { 'content-type': 'application/json', 'if-match': `"${current?.backup.generation ?? 0}"`,
        'idempotency-key': randomUUID() },
      body: JSON.stringify(envelope),
    }, identity.id);
    if (!response.ok) throw new Error(`BACKUP_UPLOAD_FAILED${safeFailureSuffix(response.status, response.value)}`);
    const result = response.value as { id?: unknown; generation?: unknown; sha256?: unknown };
    if (!result || result.id !== identity.id || result.generation !== generation || result.sha256 !== envelope.sha256)
      throw new Error('BACKUP_RESPONSE_INVALID');
    assertHeld();
    writeIdentity(options.identityFile, { ...identity, generation }, deps.fsyncIdentity);
    snapshot?.confirm();
    return { id: identity.id, generation };
  } finally { plaintext.fill(0); current?.plaintext.fill(0); }
}

/** Newest generation seen per backup id, kept when a recovery is given back: an account rolled back later is still refused. */
function seenGenerations(path: string): Record<string, number> {
  if (!existsSync(`${path}.seen`)) return {};
  const seen = JSON.parse(privateText(`${path}.seen`)) as Record<string, number> | null;
  if (!seen || typeof seen !== 'object' || !Object.values(seen).every(Number.isSafeInteger)) throw new Error('BACKUP_IDENTITY_INVALID');
  return seen;
}

/** A recovery key may take over this machine only when nothing real is lost: no identity yet, the same recovery stopped half way,
 *  or an identity whose backup never reached the account (an older empty push left those behind). */
async function recoverOver(call: ReturnType<typeof requestContext>['call'], path: string, key: BackupIdentity): Promise<{ resumed: boolean; identity: BackupIdentity }> {
  const recovered = { ...key, generation: Math.max(key.generation, seenGenerations(path)[key.id] ?? 0) };
  if (!existsSync(path)) return { resumed: false, identity: recovered };
  const prior = readIdentity(path);
  if (prior.id === recovered.id && prior.restoreRequired && (['recoveryPublicKey', 'recoverySecretKey', 'senderPublicKey', 'senderSecretKey'] as const)
    .every(name => prior[name] === recovered[name])) // keep the rollback floor this machine has already seen
    return { resumed: true, identity: { ...recovered, generation: Math.max(prior.generation, recovered.generation) } };
  if (prior.id !== recovered.id && prior.generation === 0) {
    const uploaded = await readCurrent(call, prior);
    if (!uploaded) return { resumed: false, identity: recovered };
    uploaded.plaintext.fill(0);
  }
  throw new Error('BACKUP_IDENTITY_CHANGED');
}

export async function restoreSecretBackup(options: SecretBackupOptions & { overwrite?: boolean }, deps: SecretBackupDeps = {}): Promise<{ count: number; generation: number }> {
  return withIdentityLock(options.identityFile, deps, assertHeld => restoreSecretBackupLocked(options, deps, assertHeld));
}
async function restoreSecretBackupLocked(options: SecretBackupOptions & { overwrite?: boolean }, deps: SecretBackupDeps,
  assertHeld: () => void): Promise<{ count: number; generation: number }> {
  const { call, organization } = requestContext(options, deps);
  const recovering = options.recoveryKey !== undefined;
  if (recovering && organization) throw new Error('BACKUP_IDENTITY_CHANGED');
  if (!recovering && options.machineIdentity && !existsSync(options.identityFile)) throw new Error('BACKUP_NOT_FOUND');
  const recovery = recovering ? await recoverOver(call, options.identityFile, recoveredIdentity(options.recoveryKey!)) : undefined;
  const identity = recovery ? recovery.identity
    : readDurableIdentity(options.identityFile, organization?.ref, deps.fsyncIdentity);
  const current = await readCurrent(call, identity).catch(error => {
    if (recovering && error.message === 'BACKUP_RECOVERY_DENIED') throw new Error('BACKUP_RECOVERY_KEY_MISMATCH');
    throw error;
  });
  if (!current) throw new Error('BACKUP_NOT_FOUND');
  const { backup, plaintext } = current;
  let entries: Record<string, string>;
  try {
    const payload = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(plaintext)) as { version?: unknown; entries?: unknown };
    if (payload.version !== 1 || !payload.entries || typeof payload.entries !== 'object' || Array.isArray(payload.entries))
      throw new Error('BACKUP_CONTENT_INVALID');
    entries = payload.entries as Record<string, string>;
    if (!Object.entries(entries).length || Object.entries(entries).some(([id, value]) =>
      !isExportableMigrationStaticId(id) || typeof value !== 'string' || !value)) throw new Error('BACKUP_CONTENT_INVALID');
    assertDistinctMigrationStaticIds(Object.keys(entries));
    if (organization && JSON.stringify(Object.keys(entries).sort()) !== JSON.stringify(organization.names))
      throw new Error('BACKUP_CONTENT_INVALID');
  } finally { plaintext.fill(0); }
  assertHeld();
  const advanced = recovering || backup.generation > identity.generation;
  const pending = { ...identity, generation: backup.generation, restoreRequired: !organization || undefined };
  if (recovering) writeBackupPrivate(options.identityFile, JSON.stringify(pending), deps.fsyncIdentity); // checked by recoverOver
  else if (advanced) writeIdentity(options.identityFile, pending, deps.fsyncIdentity);
  assertHeld();
  const result = await (deps.importSecrets ?? importSecretBatchAsync)(entries, options.overwrite ?? false);
  if (!result.imported) {
    // Nothing was imported, so this machine never took the identity over: the next sign-in offers recovery again.
    // A resumed recovery keeps it: its first run may have imported the keys and stopped right after.
    if (recovery && !recovery.resumed) {
      assertHeld();
      writeBackupPrivate(`${options.identityFile}.seen`, JSON.stringify({ ...seenGenerations(options.identityFile), [identity.id]: backup.generation }), deps.fsyncIdentity);
      assertHeld();
      unlinkSync(options.identityFile);
      syncParentDirectory(options.identityFile, { fsync: deps.fsyncIdentity ?? fsyncSync });
    }
    throw new Error('BACKUP_IMPORT_CONFLICT');
  }
  if (!organization && (advanced || identity.restoreRequired)) {
    assertHeld();
    writeIdentity(options.identityFile, { ...identity, generation: backup.generation, restoreRequired: undefined }, deps.fsyncIdentity);
  }
  return { count: Object.keys(entries).length, generation: backup.generation };
}

export async function statusSecretBackup(options: SecretBackupOptions, deps: SecretBackupDeps = {}): Promise<{ remote: string; generation: number | null; localGeneration: number | null }> {
  const { call, organization } = requestContext(options, deps);
  const identity = existsSync(options.identityFile) ? readIdentity(options.identityFile, organization?.ref) : null;
  if (organization) {
    const current = identity && await readCurrent(call, identity);
    current && current.plaintext.fill(0);
    return { remote: current ? 'present' : identity ? 'absent' : 'unknown', generation: current ? current.backup.generation : null,
      localGeneration: identity?.generation ?? null };
  }
  const response = await call(endpoint);
  if (!response.ok) throw new Error(`BACKUP_REMOTE_UNAVAILABLE${safeFailureSuffix(response.status, response.value)}`);
  const body = response.value as { backups?: unknown };
  if (!body || !Array.isArray(body.backups)) throw new Error('BACKUP_RESPONSE_INVALID');
  const match = identity && body.backups.find((item: unknown) => item && typeof item === 'object'
    && (item as { id?: unknown }).id === identity.id) as { generation?: unknown } | undefined;
  const generation = match && Number.isSafeInteger(match.generation) ? match.generation as number : null;
  // Generation zero = this machine never uploaded, so a backup on the account comes from another machine.
  return { remote: match ? 'present' : !identity?.generation && body.backups.length ? 'unknown' : 'absent',
    generation, localGeneration: identity?.generation ?? null };
}
