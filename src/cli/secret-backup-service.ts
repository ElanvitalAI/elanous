/** Member-scoped, client-encrypted static-secret backup. The Nexus API only sees signed ciphertext. */
import { isMemberSyncId, signInOf } from './secret-sync-names.js';
import { syncParentDirectory } from '../platform/durable-dir.js';
import { createHash, createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { closeSync, existsSync, fstatSync, fsyncSync, openSync, unlinkSync, writeFileSync } from 'node:fs';
import { constants } from 'node:fs';
import { createBackupRecoveryKeyPair, createBackupSenderKeyPair, decryptMemberBackup, encryptMemberBackup,
  MAX_BACKUP_WIRE_BYTES, type EncryptedMemberBackup } from '../members/backup-crypto.js';
import { privateText, writeBackupPrivate } from './private-file.js';
import { checkVaultOwner, holdsCompanyVault, readVaultOwner, vaultAccount, vaultMark, vaultOrigin, vaultOwnerPath, writeVaultOwner,
  type VaultAccount, type VaultClaim, type VaultKind } from './vault-owner.js';
import { dpapiBackupSnapshot } from '../nexus/config/secrets/file-backend.js';
import { currentBackendId, getSecretAsync, importSecretBatchAsync, listSecretIdsAsync } from '../nexus/config/secrets/index.js';
import { assertDistinctMigrationStaticIds, isExportableMigrationStaticId } from './credentials-migration-bundle.js';
import { elanousStateRoot } from '../autopilot/state-paths.js';
import { organizationBackupHeaders, organizationBackupTransport, resolveOrganizationBackup } from './secret-backup-gcs.js';
import vaultSyncPolicy from '../../graphs/policies/vault-sync.yaml';
import type { SecretSyncEnvelope } from './secret-sync-service.js';
import type { VaultCard } from '../members/vault-items.js';
import { createBackupDevice, type BackupAnswer, type BackupCall, type BackupKey } from './backup-device.js';
import { acquireLockAsync } from '../storage/file-lock.js';

export { privateText, writeBackupPrivate };

interface BackupIdentity {
  version: 1;
  id: string;
  generation: number;
  organizationScope?: string;
  restoreRequired?: boolean;
  /** Names whose value here differed from the backup when this computer joined it, each with a mark of the value that stayed here.
   *  While that value is unchanged, an upload leaves the backup's own value alone. */
  kept?: Record<string, string>;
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
  /** Does this machine hold headquarters keys? Production reads the headquarters vault index. */
  companyKeys?: () => boolean;
  /** Clock for recovery drill audit records. */
  now?: () => Date;
}

/** What the key-by-key sync needs from the backup of this computer: the doors, the card, and the sealed backup itself. */
export interface MemberVaultSyncContext {
  /** `long`: the server may hold this answer back for a while. */
  readonly call: (path: string, init: RequestInit, id: string, key: BackupKey, long: boolean) => Promise<BackupAnswer>;
  readonly card: VaultCard; readonly key: BackupKey; readonly mark: Readonly<Record<string, string>>;
  readonly envelope: () => Promise<SecretSyncEnvelope | null>;
}

export interface SecretBackupOptions {
  baseUrl: string;
  sessionFile?: string;
  /** Used only by trusted callers that supplied the session through standard input. */
  session?: string;
  identityFile: string;
  machineIdentity?: boolean;
  recoveryKey?: string;
  /** The person's answer to «whose keys are these?», needed only while nothing is recorded. */
  claim?: VaultClaim;
  /** The person asked for a vault although nothing is saved here yet. Without it a push of nothing is refused, so that nothing makes a vault by itself. */
  empty?: boolean;
}

const idPattern = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const endpoint = '/v1/members/secret-backups';
/** Existing member door: GET answers the signed-in member and the companies it belongs to. */
const accountEndpoint = '/v1/members/org-code';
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
function requestContext(options: SecretBackupOptions, deps: SecretBackupDeps, ceilingMs = REQUEST_TIMEOUT_MS) {
  const url = new URL(options.baseUrl);
  const organization = url.protocol === 'gs:' ? resolveOrganizationBackup(url, deps.stateDir ?? elanousStateRoot()) : undefined;
  if (!organization && ((url.protocol !== 'https:' && !(url.protocol === 'http:' && (url.hostname === 'localhost' || url.hostname === '127.0.0.1')))
    || url.username || url.password || url.pathname !== '/' || url.search || url.hash)) throw new Error('BACKUP_URL_INVALID');
  const session = !organization ? options.session ?? (options.sessionFile ? privateText(options.sessionFile).trim() : undefined) : undefined;
  if (!organization && (!session || /[\s;\r\n]/.test(session))) throw new Error('BACKUP_SESSION_INVALID');
  const client = deps.fetch ?? fetch;
  const gcs = organization && organizationBackupTransport(organization, client, deps.organizationHeaders ?? organizationBackupHeaders);
  const timeoutMs = deps.timeoutMs ?? ceilingMs;
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > ceilingMs)
    throw new Error('BACKUP_TIMEOUT_INVALID');
  const send: BackupCall = async (path, init = {}, id) => {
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
        headers: { ...(session?.startsWith('eds_')
          ? { authorization: `Bearer ${session}` }
          : { cookie: `__Host-elanous_member_session=${encodeURIComponent(session ?? '')}` }),
          ...(init.headers as Record<string, string> | undefined) },
      }).catch((error: unknown) => {
        // No answer at all is «no internet», not «the server failed».
        if (controller.signal.aborted || (error instanceof Error && /^[A-Z][A-Z_]+$/.test(error.message))) throw error;
        throw new Error('BACKUP_OFFLINE');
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
  // A company vault is opened and filled only by a computer the company approved; a cloud bucket has its own rule.
  const device = createBackupDevice({ call: send, stateDir: deps.stateDir ?? elanousStateRoot(), ...(deps.now ? { now: deps.now } : {}) });
  return { call: organization ? send : device.call, plain: send, organization, device };
}
function keys(identity: BackupIdentity) {
  return { recovery: { publicKey: decode(identity.recoveryPublicKey, 32), secretKey: decode(identity.recoverySecretKey, 32) },
    sender: { publicKey: decode(identity.senderPublicKey, 32), privateKey: decode(identity.senderSecretKey, 64) } };
}
const keptMark = (identity: BackupIdentity, name: string, value: string): string =>
  createHmac('sha256', decode(identity.recoverySecretKey, 32)).update(`${name}\0${value}`).digest('base64url');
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

/** The account behind this sign-in, asked now. For a command that must know whose vault it writes to, without making a backup. */
export async function askVaultAccount(options: { readonly baseUrl: string; readonly session: string }, deps: SecretBackupDeps = {}): Promise<VaultAccount> {
  return readAccount(requestContext({ ...options, identityFile: '' }, deps).call);
}
async function readAccount(call: BackupCall): Promise<VaultAccount> {
  const response = await call(accountEndpoint);
  if (!response.ok) throw new Error(`BACKUP_ACCOUNT_UNKNOWN${safeFailureSuffix(response.status, response.value)}`);
  return vaultAccount(response.value);
}

/** Website sign-ins and slots travel only key by key. How many this computer has, as a person counts them; 0 while that way is closed for this member.
 *  Only the open door asks an unsigned request for a known computer; a closed one and a server without it say «not found». A look, so nothing is registered. */
async function signInsThatCanGo(plain: BackupCall, names: readonly string[]): Promise<number> {
  const count = new Set(names.filter(name => isMemberSyncId(name) && !isExportableMigrationStaticId(name)).map(signInOf)).size;
  if (!count) return 0;
  const answer = await plain(`/v1/members/vault/${randomUUID()}/pull`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-elanous-vault-kind': 'personal' },
    body: JSON.stringify({ epoch: null, after: 0, limit: 1 }) }).catch(() => null);
  return answer?.status === 403 && (answer.value as { error?: unknown } | null)?.error === 'device-required' ? count : 0;
}

async function readCurrent(call: BackupCall, identity: BackupIdentity, from: BackupKey['from'] = 'own-backup'): Promise<{
  backup: EncryptedMemberBackup; plaintext: Uint8Array;
} | null> {
  const response = await call(`${endpoint}/${identity.id}`, {}, identity.id, { secret: identity.senderSecretKey, from });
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

/** Asks the same questions as a backup does before a key leaves this computer. Null where the sync has no place: a company's own storage. */
export async function memberVaultSyncContext(options: SecretBackupOptions, deps: SecretBackupDeps = {}): Promise<MemberVaultSyncContext | null> {
  const { call, organization } = requestContext(options, deps);
  if (organization) return null;
  const held = requestContext(options, deps, vaultSyncPolicy.held_answer_ms).call;
  const account = await readAccount(call), companyKeys = (deps.companyKeys ?? holdsCompanyVault)(), recorded = readVaultOwner(vaultOwnerPath(deps.stateDir));
  const owner = checkVaultOwner({ owner: recorded, account, companyKeys, claim: options.claim });
  const identity = readDurableIdentity(options.identityFile, undefined, deps.fsyncIdentity), { recovery, sender } = keys(identity);
  return {
    call: (path, init, id, key, long) => (long ? held : call)(path, init, id, key), key: { secret: identity.senderSecretKey, from: 'own-backup' }, mark: vaultMark(owner),
    card: { vault: identity.id, recoverySecret: recovery.secretKey, recoveryPublic: recovery.publicKey, senderPrivate: sender.privateKey, senderPublic: sender.publicKey },
    async envelope() {
      const current = await readCurrent(call, identity);
      if (!current) return null;
      try {
        const kept = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(current.plaintext)) as { version?: unknown; entries?: unknown; owner?: unknown };
        if (kept.version !== 1 || !kept.entries || typeof kept.entries !== 'object' || Array.isArray(kept.entries)) throw new Error('BACKUP_CONTENT_INVALID');
        const entries = kept.entries as Record<string, string>;
        if (Object.entries(entries).some(([id, value]) => !isExportableMigrationStaticId(id) || typeof value !== 'string' || !value)) throw new Error('BACKUP_CONTENT_INVALID');
        checkVaultOwner({ owner, account, companyKeys, incoming: { origin: vaultOrigin(kept.owner), vaultEmpty: false } });
        const same = identity.generation === current.backup.generation && !identity.restoreRequired;
        return { generation: current.backup.generation, entries, had: new Set(same ? Object.keys(entries).filter(name => !identity.kept?.[name]) : []) };
      } finally { current.plaintext.fill(0); }
    },
  };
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
  const { call, plain, organization } = requestContext(options, deps);
  const newIdentity = () => identityForPush(options.identityFile, assertHeld, organization?.ref, deps.fsyncIdentity);
  const ownerFile = vaultOwnerPath(deps.stateDir);
  // Before a key is read: whose vault is this, and is that the account that is signed in?
  const owner = organization ? undefined : checkVaultOwner({ owner: readVaultOwner(ownerFile), account: await readAccount(call),
    companyKeys: (deps.companyKeys ?? holdsCompanyVault)(), claim: options.claim });
  let identity = existsSync(options.identityFile) ? await newIdentity() : undefined;
  const snapshot = !organization && !deps.listSecrets && !deps.getSecret && currentBackendId() === 'file'
    ? dpapiBackupSnapshot(isExportableMigrationStaticId, id => {
      (deps.output ?? console).error(`BACKUP_DPAPI_DECRYPT_FAILED\t${id}`);
    }) : undefined;
  const ids = organization?.names ?? (snapshot ? Object.keys(snapshot.entries)
    : (await (deps.listSecrets ?? listSecretIdsAsync)()).filter(isExportableMigrationStaticId)).sort();
  if (ids.some(id => !isExportableMigrationStaticId(id))) throw new Error('BACKUP_CONTENT_INVALID');
  // No key of the backup's own list, but sign-ins that go key by key: an empty backup is what the other computers join by.
  const joinOnly = !ids.length && !organization && (options.empty === true || await signInsThatCanGo(plain, await (deps.listSecrets ?? listSecretIdsAsync)()) > 0);
  if (!ids.length && !joinOnly) throw new Error('BACKUP_EMPTY');
  assertDistinctMigrationStaticIds(ids);
  const entries: Record<string, string> = {};
  for (const id of ids) {
    const value = snapshot ? snapshot.entries[id] : await (deps.getSecret ?? getSecretAsync)(id);
    if (value === undefined) throw new Error('BACKUP_LISTED_SECRET_MISSING');
    if (!value) throw new Error('BACKUP_CONTENT_INVALID');
    entries[id] = value;
  }
  if (!Object.keys(entries).length && !joinOnly) throw new Error('BACKUP_EMPTY');
  // Created only once there is something to upload: an identity left by an empty push would hide a backup made on another machine.
  identity ??= await newIdentity();
  const pack = () => new TextEncoder().encode(JSON.stringify({ version: 1, entries,
    ...(owner ? { owner: { kind: owner.kind, ...(owner.orgId ? { orgId: owner.orgId } : {}) } } : {}) }));
  let plaintext = pack();
  let current: Awaited<ReturnType<typeof readCurrent>> = null;
  try {
    // A POST may have committed before its response was lost. Always inspect the remote slot,
    // even while the local anchor is zero; only the locally pinned sender may reconcile it.
    current = await readCurrent(call, identity);
    if (current && identity.kept) {
      const theirs = (JSON.parse(new TextDecoder().decode(current.plaintext)) as { entries?: Record<string, unknown> }).entries ?? {};
      for (const [name, mark] of Object.entries(identity.kept)) {
        const [mine, other] = [entries[name], theirs[name]];
        if (mine !== undefined && typeof other === 'string' && keptMark(identity, name, mine) === mark) entries[name] = other;
      }
      plaintext.fill(0);
      plaintext = pack();
    }
    // Never over a backup that has keys: this computer not having them is no reason to empty it.
    if (joinOnly && current && Object.keys((JSON.parse(new TextDecoder().decode(current.plaintext)) as { entries?: object }).entries ?? {}).length) throw new Error('BACKUP_EMPTY');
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
        if (owner) writeVaultOwner(ownerFile, owner);
        snapshot?.confirm();
        return { id: identity.id, generation: current.backup.generation };
      }
    }
    if (joinOnly && current) return { id: identity.id, generation: current.backup.generation }; // it is there already
    const generation = (current?.backup.generation ?? 0) + 1;
    const envelope = await encryptMemberBackup(plaintext, keys(identity).recovery.publicKey, keys(identity).sender,
      { id: identity.id, generation, dataKind: 'secrets' });
    assertHeld();
    const response = await call(current ? `${endpoint}/${identity.id}` : endpoint, {
      method: current ? 'PUT' : 'POST',
      headers: { 'content-type': 'application/json', 'if-match': `"${current?.backup.generation ?? 0}"`,
        'idempotency-key': randomUUID(), 'x-elanous-asks-consent': '1', ...(owner ? vaultMark(owner) : {}) },
      body: JSON.stringify(envelope),
    }, identity.id, { secret: identity.senderSecretKey, from: 'own-backup' });
    if (!response.ok) throw new Error(`BACKUP_UPLOAD_FAILED${safeFailureSuffix(response.status, response.value)}`);
    const result = response.value as { id?: unknown; generation?: unknown; sha256?: unknown };
    if (!result || result.id !== identity.id || result.generation !== generation || result.sha256 !== envelope.sha256)
      throw new Error('BACKUP_RESPONSE_INVALID');
    assertHeld();
    if (owner) writeVaultOwner(ownerFile, owner);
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
async function recoverOver(call: BackupCall, path: string, key: BackupIdentity): Promise<{ resumed: boolean; identity: BackupIdentity }> {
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

/** `count` came in, `same` were already here with the same value, `kept` (names only) stay as they are on this computer. */
export interface RestoredBackup { readonly count: number; readonly generation: number; readonly same: number; readonly kept: readonly string[] }

export async function restoreSecretBackup(options: SecretBackupOptions & { overwrite?: boolean }, deps: SecretBackupDeps = {}): Promise<RestoredBackup> {
  return withIdentityLock(options.identityFile, deps, assertHeld => restoreSecretBackupLocked(options, deps, assertHeld));
}
async function restoreSecretBackupLocked(options: SecretBackupOptions & { overwrite?: boolean }, deps: SecretBackupDeps,
  assertHeld: () => void): Promise<RestoredBackup> {
  const { call, organization } = requestContext(options, deps);
  const recovering = options.recoveryKey !== undefined;
  const ownerFile = vaultOwnerPath(deps.stateDir);
  const vaultOwner = organization ? null : readVaultOwner(ownerFile);
  const account = organization ? undefined : await readAccount(call);
  if (account && vaultOwner?.memberId && vaultOwner.memberId !== account.memberId) throw new Error('BACKUP_OWNER_MISMATCH');
  if (recovering && organization) throw new Error('BACKUP_IDENTITY_CHANGED');
  if (!recovering && options.machineIdentity && !existsSync(options.identityFile)) throw new Error('BACKUP_NOT_FOUND');
  const recovery = recovering ? await recoverOver(call, options.identityFile, recoveredIdentity(options.recoveryKey!)) : undefined;
  const identity = recovery ? recovery.identity
    : readDurableIdentity(options.identityFile, organization?.ref, deps.fsyncIdentity);
  const current = await readCurrent(call, identity, recovering ? 'card' : 'own-backup').catch(error => {
    if (recovering && error.message === 'BACKUP_RECOVERY_DENIED') throw new Error('BACKUP_RECOVERY_KEY_MISMATCH');
    throw error;
  });
  if (!current) throw new Error('BACKUP_NOT_FOUND');
  const { backup, plaintext } = current;
  let entries: Record<string, string>;
  let owner: ReturnType<typeof checkVaultOwner> | undefined;
  try {
    const payload = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(plaintext)) as { version?: unknown; entries?: unknown; owner?: unknown };
    if (payload.version !== 1 || !payload.entries || typeof payload.entries !== 'object' || Array.isArray(payload.entries))
      throw new Error('BACKUP_CONTENT_INVALID');
    entries = payload.entries as Record<string, string>;
    if (!Object.entries(entries).length && organization || Object.entries(entries).some(([id, value]) =>
      !isExportableMigrationStaticId(id) || typeof value !== 'string' || !value)) throw new Error('BACKUP_CONTENT_INVALID');
    assertDistinctMigrationStaticIds(Object.keys(entries));
    if (organization && JSON.stringify(Object.keys(entries).sort()) !== JSON.stringify(organization.names))
      throw new Error('BACKUP_CONTENT_INVALID');
    // Decided before anything on this machine changes: another vault's keys are never mixed into this one.
    if (account) owner = checkVaultOwner({ owner: vaultOwner, account, companyKeys: (deps.companyKeys ?? holdsCompanyVault)(), claim: options.claim,
      incoming: { origin: vaultOrigin(payload.owner),
        vaultEmpty: !(await (deps.listSecrets ?? listSecretIdsAsync)()).some(isExportableMigrationStaticId) } });
  } finally { plaintext.fill(0); }
  assertHeld();
  const advanced = recovering || backup.generation > identity.generation;
  const pending = { ...identity, generation: backup.generation, restoreRequired: !organization || undefined };
  if (recovering) writeBackupPrivate(options.identityFile, JSON.stringify(pending), deps.fsyncIdentity); // checked by recoverOver
  else if (advanced) writeIdentity(options.identityFile, pending, deps.fsyncIdentity);
  assertHeld();
  const bring = deps.importSecrets ?? importSecretBatchAsync;
  let result = Object.keys(entries).length ? await bring(entries, options.overwrite ?? false) : { imported: true, conflicts: [], changedSinceConfirmation: false };
  const kept: Record<string, string> = {};
  let missing = entries;
  // Names that are already here never stop a member's computer from joining its backup: what is here stays, only the rest comes in.
  if (!result.imported && !organization) {
    missing = { ...entries };
    for (const name of result.conflicts) {
      const here = await (deps.getSecret ?? getSecretAsync)(name);
      if (here === undefined) throw new Error('BACKUP_LISTED_SECRET_MISSING');
      if (here !== entries[name]) kept[name] = keptMark(identity, name, here);
      delete missing[name];
    }
    assertHeld();
    // A name that appeared in this moment is a conflict again: refused as a whole, and the next try sees it.
    result = Object.keys(missing).length ? await bring(missing, false) : { ...result, imported: true };
  }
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
  if (owner) writeVaultOwner(ownerFile, owner);
  const names = Object.keys(kept);
  if (!organization && (advanced || identity.restoreRequired || names.length || identity.kept)) {
    assertHeld();
    writeIdentity(options.identityFile, { ...identity, generation: backup.generation, restoreRequired: undefined,
      kept: names.length ? kept : undefined }, deps.fsyncIdentity);
  }
  const count = Object.keys(missing).length;
  return { count, generation: backup.generation, same: Object.keys(entries).length - count - names.length, kept: names };
}

export async function statusSecretBackup(options: SecretBackupOptions, deps: SecretBackupDeps = {}): Promise<{ remote: string; generation: number | null; localGeneration: number | null; vault?: VaultStatus; device?: BackupDeviceStatus; backupKeys: { count: number; signIns: number; localOnly: string[] } }> {
  const { call, plain, organization, device } = requestContext(options, deps);
  const identity = existsSync(options.identityFile) ? readIdentity(options.identityFile, organization?.ref) : null;
  const names = await (deps.listSecrets ?? listSecretIdsAsync)();
  const backupKeys = { count: names.filter(isExportableMigrationStaticId).length, signIns: organization ? 0 : await signInsThatCanGo(plain, names), localOnly: names.filter(id => !isExportableMigrationStaticId(id)).sort() };
  if (organization) {
    const current = identity && await readCurrent(call, identity);
    current && current.plaintext.fill(0);
    return { remote: current ? 'present' : identity ? 'absent' : 'unknown', generation: current ? current.backup.generation : null,
      localGeneration: identity?.generation ?? null, backupKeys };
  }
  const response = await call(endpoint);
  if (!response.ok) throw new Error(`BACKUP_REMOTE_UNAVAILABLE${safeFailureSuffix(response.status, response.value)}`);
  const body = response.value as { backups?: unknown };
  if (!body || !Array.isArray(body.backups)) throw new Error('BACKUP_RESPONSE_INVALID');
  const match = identity && body.backups.find((item: unknown) => item && typeof item === 'object'
    && (item as { id?: unknown }).id === identity.id) as { generation?: unknown } | undefined;
  const generation = match && Number.isSafeInteger(match.generation) ? match.generation as number : null;
  let asked: Promise<VaultAccount> | undefined;
  const account = () => asked ??= readAccount(call); // both answers below are about one and the same account
  // Generation zero = this machine never uploaded, so a backup on the account comes from another machine.
  return { remote: match ? 'present' : !identity?.generation && body.backups.length ? 'unknown' : 'absent',
    generation, localGeneration: identity?.generation ?? null, vault: await vaultStatus(account, deps, body.backups.length, !match && !!identity?.generation),
    device: await deviceStatus(account, device, deps), backupKeys };
}

/** What a screen needs to ask or explain: counts and kinds only, no member number, no key name. */
export interface BackupDeviceStatus {
  /** `new`: the company was not asked yet; the first upload or restore asks. `unknown`: the server could not be asked. */
  readonly state: 'approved' | 'waiting' | 'refused' | 'new' | 'not-needed' | 'unknown';
  readonly name?: string; readonly askedAt?: string;
  /** The same six characters stand on the computer that approves. */
  readonly check?: string;
  readonly approvers?: readonly ('approved-device' | 'company-admin')[];
  /** Every approved computer is gone: both are needed. */
  readonly needs?: readonly ('company-admin' | 'recovery-key')[];
}
type DeviceDoor = ReturnType<typeof createBackupDevice>;
type ListedDevice = { id: string; name: string; system: string; askedAt: string; state: string; askedBy: string; check: string; own: boolean };
async function companyDevices(door: DeviceDoor, orgId: string): Promise<{ devices: ListedDevice[]; canApprove: string | null; allLost: boolean }> {
  const answer = await door.ask(`/v1/members/devices/company/${orgId}`);
  if (!answer.ok) throw new Error(`BACKUP_DEVICES_UNAVAILABLE${safeFailureSuffix(answer.status, answer.value)}`);
  const body = answer.value as { devices?: unknown; canApprove?: unknown; allLost?: unknown };
  if (!Array.isArray(body?.devices)) throw new Error('BACKUP_RESPONSE_INVALID');
  return { devices: body.devices as ListedDevice[], canApprove: typeof body.canApprove === 'string' ? body.canApprove : null, allLost: body.allLost === true };
}
/** The company this computer's vault belongs to, or the only one this sign-in is an account of. */
async function companyOf(account: () => Promise<VaultAccount>, deps: SecretBackupDeps, slug?: string): Promise<string | null> {
  const owner = readVaultOwner(vaultOwnerPath(deps.stateDir));
  if (!slug && owner?.kind === 'personal') return null;
  const orgs = (await account()).orgs.filter(org => org.companyLogin);
  if (slug) return orgs.find(org => org.slug === slug)?.orgId ?? null;
  return owner?.orgId ?? (orgs.length === 1 ? orgs[0]!.orgId : null);
}
async function deviceStatus(account: () => Promise<VaultAccount>, door: DeviceDoor, deps: SecretBackupDeps): Promise<BackupDeviceStatus> {
  try {
    const orgId = await companyOf(account, deps);
    if (!orgId) return { state: 'not-needed' };
    const { devices, allLost } = await companyDevices(door, orgId);
    const mine = devices.find(item => item.own);
    if (!mine) return { state: 'new', ...door.self() };
    if (mine.state !== 'waiting' && mine.state !== 'approved' && mine.state !== 'refused') return { state: 'unknown' };
    return { state: mine.state, name: mine.name, askedAt: mine.askedAt, check: mine.check,
      ...(mine.state !== 'waiting' ? {} : allLost ? { needs: ['company-admin', 'recovery-key'] as const } : { approvers: ['approved-device', 'company-admin'] as const }) };
  } catch { return { state: 'unknown' }; }
}
export async function listBackupDevices(options: SecretBackupOptions & { org?: string }, deps: SecretBackupDeps = {}) {
  const { call, device } = requestContext(options, deps);
  const orgId = await companyOf(() => readAccount(call), deps, options.org);
  if (!orgId) throw new Error('BACKUP_COMPANY_ACCOUNT_REQUIRED');
  const { devices, canApprove, allLost } = await companyDevices(device, orgId);
  return { canApprove, allLost, devices: devices.map(({ own, ...item }) => ({ ...item, thisComputer: own })) };
}
export async function decideBackupDevice(options: SecretBackupOptions & { org?: string; deviceId: string; decision: 'approve' | 'refuse' }, deps: SecretBackupDeps = {}) {
  if (!idPattern.test(options.deviceId)) throw new Error('BACKUP_DEVICE_DECISION:404:device-gone');
  const { call, device } = requestContext(options, deps);
  const orgId = await companyOf(() => readAccount(call), deps, options.org);
  if (!orgId) throw new Error('BACKUP_COMPANY_ACCOUNT_REQUIRED');
  const answer = await device.ask(`/v1/members/devices/company/${orgId}/${options.deviceId}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ decision: options.decision }) });
  const value = answer.value as { state?: unknown; needs?: unknown; reason?: unknown };
  if (!answer.ok) throw new Error(`BACKUP_DEVICE_DECISION${safeFailureSuffix(answer.status, { error: value?.reason })}`);
  return { state: String(value.state), ...(Array.isArray(value.needs) ? { needs: value.needs as string[] } : {}) };
}

export interface VaultStatus {
  /** Whose keys this machine holds, as recorded. `other` = another account's; `unknown` = recorded, but the account could not be asked. */
  readonly owner: 'none' | 'this' | 'other' | 'unknown' | 'unreadable';
  readonly kind: VaultKind | null;
  readonly companyKeys: boolean;
  /** null = the account could not be asked right now. */
  readonly account: { readonly companies: readonly string[]; readonly companyLogins: readonly string[];
    /** What people call each company, by its short name. */
    readonly names?: Readonly<Record<string, string>>; readonly backups: number } | null;
}
async function vaultStatus(ask: () => Promise<VaultAccount>, deps: SecretBackupDeps, backups: number, backedUpElsewhere: boolean): Promise<VaultStatus> {
  const companyKeys = (deps.companyKeys ?? holdsCompanyVault)();
  const account = await ask().catch(() => null);
  const shown = account && { companies: account.orgs.map(org => org.slug),
    companyLogins: account.orgs.filter(org => org.companyLogin).map(org => org.slug), names: Object.fromEntries(account.orgs.map(org => [org.slug, org.name ?? org.slug])), backups };
  let owner: ReturnType<typeof readVaultOwner>;
  try { owner = readVaultOwner(vaultOwnerPath(deps.stateDir)); }
  catch { return { owner: 'unreadable', kind: null, companyKeys, account: shown }; }
  return { owner: !owner?.memberId ? backedUpElsewhere ? 'other' : 'none' : !account ? 'unknown' : owner.memberId === account.memberId ? 'this' : 'other',
    kind: owner?.kind ?? (companyKeys ? 'company' : null), companyKeys,
    account: shown };
}
