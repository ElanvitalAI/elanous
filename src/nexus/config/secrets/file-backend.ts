import { assertNotMyInfoId, checkedProfilePayload, isMyInfoId, MY_INFO_PREFIX, myInfoPolicy, validProfile, withoutMyInfo } from '../../../browser-shared/my-info-policy.js';
// NEXUS · FileBackend (Phase N-3.5 PR σ)
//
// Reads / writes `~/.elanous/secrets.json` (0o600). Implementation moved
// from src/nexus/config/secrets.ts so the registry can swap backends
// without touching caller code. The legacy module re-exports this
// backend's accessor functions to preserve backwards compatibility.

import { existsSync, mkdirSync, readFileSync, writeFileSync, renameSync, copyFileSync, unlinkSync, chmodSync, openSync, fsyncSync, closeSync } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import { dirname, join } from 'node:path';
import { acquireLockSync } from '../../../storage/file-lock.js';
import { SECRETS_VERSION, type SecretsFile } from '../types.js';
import { secretsPath } from '../paths.js';
import { assertSharedSecretId, isAppSecretId, type SecretBackend, type SecretBackendAvailability, type SyncReadableBackend } from './types.js';
import { assertCredentialSlotId, assertTransferableStaticCredentialSlotId } from './cred-slot-schema.js';
import { appSecretId, appSecretIdForExistingApp, appSecretLockKeyForLegacyId, beginAppSecretEvent, createAppSecretEvent, finishAppSecretEvent, hasAppSecretEventForId, hasCommittedAppSecretRevoke, recoverAppSecretEvents, syncAppSecretLedgerDurability, withAppSecretLock, withAppSecretLockSync } from './app-secret-ledger.js';

import type { WritableDpapi } from '../../../platform/dpapi-node.js';
import { openSecretEnvelope, parseSecretRef } from './dpapi-envelope.js';
import * as nativeDpapi from '../../../platform/dpapi.js';
import type { Dpapi } from '../../../platform/dpapi.js';
import { detectLocale } from '../../../expression/locale.js';
import { DPAPI_FORMAT, SecretFileProtectionError, dpapiMessages, decodeSecrets, parseSecretsFile, protectBytes, serializeSecrets } from './dpapi-envelope.js';

function activeDpapi(): Dpapi | undefined {
  if ((secretFileSyncHooks.platform ?? process.platform) !== 'win32') return;
  const adapter = secretFileSyncHooks.dpapi ?? nativeDpapi;
  if (adapter.available()) return adapter;
}

function defaultSecrets(): SecretsFile {
  return { version: SECRETS_VERSION, secrets: {} };
}

function readSecretsFile(path = secretsPath()): SecretsFile {
  if (!existsSync(path)) return defaultSecrets();
  let raw: string;
  try {
    raw = readFileSync(path, 'utf-8');
  } catch (error) {
    throw new Error(`cannot read secrets file at ${path}`, { cause: error });
  }
  return parseSecretsFile(raw, path, activeDpapi);
}

// Bind a local upload receipt to the exact ciphertext snapshot. No recovery material or
// plaintext digest is stored. A concurrent vault mutation automatically invalidates it.
function backupDigest(slots: [string, string][]): string {
  // Canonical ID order lets doctor compare all current slots with just the uploaded ones.
  slots.sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
  return createHash('sha256').update(JSON.stringify(slots)).digest('hex');
}

function protectedSnapshot() {
  const path = secretsPath();
  if (!existsSync(path)) return;
  const raw = readFileSync(path, 'utf8');
  let file: Partial<SecretsFile> & { protection?: unknown };
  try { file = JSON.parse(raw); }
  catch { return; }
  if (file?.protection !== DPAPI_FORMAT || !file.secrets || !Object.keys(file.secrets).length) return;
  return { path, file, secrets: file.secrets };
}

export function needsDpapiBackup(): boolean {
  try {
    const snapshot = protectedSnapshot();
    if (!snapshot) return false;
    try { return readFileSync(snapshot.path + '.member-backup', 'utf8') !== backupDigest(Object.entries(snapshot.secrets).filter(([id]) => !isMyInfoId(id))); }
    catch { return true; }
  } catch { return false; }
}

export function dpapiBackupSnapshot(include: (id: string) => boolean, failed: (id: string) => void) {
  if ((secretFileSyncHooks.platform ?? process.platform) !== 'win32') return;
  const snapshot = protectedSnapshot();
  if (!snapshot) return;
  const { path, file, secrets } = snapshot;
  const adapter = activeDpapi();
  const selected = Object.entries(secrets).filter(([id]) => !isMyInfoId(id) && include(id));
  // Validate the file metadata and decrypt only exportable slots. Never upload a partial set.
  const metadata = { ...file, secrets: {} };
  parseSecretsFile(JSON.stringify(metadata), path, () => adapter);
  const entries: Record<string, string> = {};
  let incomplete = false;
  for (const [id, value] of selected) {
    try { entries[id] = decodeSecrets({ [id]: value }, DPAPI_FORMAT, adapter)[id]!; }
    catch {
      failed(id);
      incomplete = true;
    }
  }
  if (incomplete) throw new Error('BACKUP_DPAPI_EXPORT_ABORTED');
  return {
    entries,
    confirm() {
      const temp = path + '.' + randomUUID() + '.tmp';
      try {
        writeFileSync(temp, backupDigest(selected), { mode: 0o600, flag: 'wx' });
        renameSync(temp, path + '.member-backup');
      } finally { if (existsSync(temp)) unlinkSync(temp); }
    },
  };
}

// Windows Bun rejects fsync on a read-only file fd but accepts an r+ fd.
// Test hooks exercise the actual backend write path with Windows fd behavior.
interface SecretFileSyncHooks {
  platform?: NodeJS.Platform;
  dpapi?: Dpapi;
  warn?: (message: string) => void;
  openFile?: (path: string, flags: 'r+') => number;
  sync?: (fd: number) => void;
}
let secretFileSyncHooks: SecretFileSyncHooks = {};
let warnedDpapiFallback = false;
export function setSecretFileSyncHooksForTest(hooks: SecretFileSyncHooks | null): void {
  secretFileSyncHooks = hooks ?? {};
  warnedDpapiFallback = false;
}
function openSecretFileForSync(path: string): number {
  return (secretFileSyncHooks.openFile ?? openSync)(path, 'r+');
}
function syncSecretFile(fd: number): void {
  (secretFileSyncHooks.sync ?? fsyncSync)(fd);
}
function syncSecretDirectory(fd: number): void {
  if ((secretFileSyncHooks.platform ?? process.platform) !== 'win32') (secretFileSyncHooks.sync ?? fsyncSync)(fd);
}

export interface AppSecretMutationTestHooks {
  beforeSecretsDirectorySync?: () => void;
  beforeLedgerDirectorySync?: () => void;
  beforeLedgerRollback?: () => void;
  beforeAbsentStateDurabilitySync?: () => void;
  afterRevokeIntent?: () => void;
  afterRevokeTargetsListed?: () => Promise<void>;
}

export interface AppSecretRevokeResult {
  revoked: number;
  alreadyAbsent: boolean;
}

function restorableSecrets(secrets: SecretsFile['secrets']) {
  return Object.fromEntries(Object.entries(secrets).filter(([id]) => !isAppSecretId(id) || !hasAppSecretEventForId(id)));
}

function writeSecretsFile(s: SecretsFile, beforeDirectorySync?: () => void, allowRawRecovery = false): void {
  const path = secretsPath();
  mkdirSync(dirname(path), { recursive: true });
  const adapter = activeDpapi();
  const backup = `${path}.bak`;
  // A surviving backup can predate the migration even when the primary file is absent.
  const previousPath = existsSync(path) ? path : adapter && existsSync(backup) ? backup : undefined;
  let backupContents: string | undefined;
  if (previousPath) {
    let previous: SecretsFile | undefined;
    try {
      previous = readSecretsFile(previousPath);
    } catch (error) {
      if (error instanceof SecretFileProtectionError || (adapter && (!allowRawRecovery || previousPath !== path))) throw error;
      if (existsSync(join(dirname(path), 'app-secret-ledger.json'))) throw new Error('ELANOUS_APP_SECRET_LEDGER_REQUIRED');
      if (adapter) {
        // Preserve unreadable bytes as an encrypted recovery artifact.
        backupContents = JSON.stringify({
          protection: DPAPI_FORMAT,
          recovery: protectBytes(readFileSync(previousPath), adapter),
        });
      }
    }
    if (previous) {
      const restorable = restorableSecrets(previous.secrets);
      backupContents = serializeSecrets({ ...previous, secrets: restorable }, adapter);
    }
  }
  const contents = serializeSecrets(s, adapter);
  if (!adapter && !warnedDpapiFallback && (secretFileSyncHooks.platform ?? process.platform) === 'win32') {
    warnedDpapiFallback = true;
    (secretFileSyncHooks.warn ?? console.warn)(dpapiMessages[detectLocale() === 'ko' ? 'ko' : 'en'].fallback);
  }
  commitSecrets(path, contents, previousPath, backupContents, beforeDirectorySync);
}

function commitSecrets(path: string, contents: string, previousPath?: string, backupContents?: string, beforeDirectorySync?: () => void) {
  const backup = `${path}.bak`;
  const tmp = `${path}.${randomUUID()}.tmp`;
  const backupTmp = `${path}.${randomUUID()}.bak.tmp`;
  try {
    writeFileSync(tmp, contents, { mode: 0o600, flag: 'wx' });
    chmodSync(tmp, 0o600);
    const tmpFd = openSecretFileForSync(tmp);
    try { syncSecretFile(tmpFd); }
    finally { closeSync(tmpFd); }
    if (previousPath) {
      if (backupContents === undefined) copyFileSync(previousPath, backupTmp);
      else writeFileSync(backupTmp, backupContents, { mode: 0o600, flag: 'wx' });
      chmodSync(backupTmp, 0o600);
      const backupFd = openSecretFileForSync(backupTmp);
      try { syncSecretFile(backupFd); }
      finally { closeSync(backupFd); }
      renameSync(backupTmp, backup);
    }
    renameSync(tmp, path);
    beforeDirectorySync?.();
    if (process.platform === 'win32') return; // Node cannot open a directory for fsync on Windows.
    const dirFd = openSync(dirname(path), 'r');
    try { syncSecretDirectory(dirFd); }
    finally { closeSync(dirFd); }
  } finally {
    if (existsSync(tmp)) unlinkSync(tmp);
    if (existsSync(backupTmp)) unlinkSync(backupTmp);
  }
}

// Electron has no Bun FFI. Keep unrelated slots encrypted, including in the backup.
export function protectedSiteVault(dpapi: WritableDpapi) {
  if (!dpapi.available()) throw new SecretFileProtectionError('unavailable', undefined);
  const path = secretsPath();
  function check(id: string) {
    if (!id.startsWith('site:')) throw new Error('Expected a site handle');
  }
  function snapshot() {
    const backup = path + '.bak';
    const source = existsSync(path) ? path : undefined;
    if (!source && existsSync(backup)) throw new Error('Vault recovery required');
    const raw = source && readFileSync(source, 'utf8');
    return { source, raw };
  }
  return {
    async getSecretAsync(id: string) {
      check(id);
      if (!existsSync(path)) return;
      const raw = readFileSync(path, 'utf8');
      if (JSON.parse(raw)?.protection !== DPAPI_FORMAT) throw new SecretFileProtectionError('decrypt', undefined);
      return parseSecretRef(raw, path, id, () => dpapi);
    },
    async setSecretAsync(id: string, value: string) {
      check(id);
      const { source, raw } = snapshot();
      const file: SecretsFile & { protection?: unknown } = raw === undefined ? defaultSecrets() : JSON.parse(raw);
      if (raw !== undefined) {
        if (file.protection !== DPAPI_FORMAT) throw new SecretFileProtectionError('decrypt', undefined);
        for (const envelope of Object.values(file.secrets)) openSecretEnvelope(envelope, file.protection);
        // Validate metadata and profile ownership before replacing any bytes.
        const probe = Object.hasOwn(file.secrets, id) ? id : Object.keys(file.secrets)[0] ?? id;
        await parseSecretRef(raw, path, probe, () => dpapi);
      }
      const cipher = await dpapi.protect(Buffer.from(JSON.stringify(value)));
      if (!cipher.length) throw new SecretFileProtectionError('encrypt', undefined);
      file.secrets[id] = DPAPI_FORMAT + ':' + Buffer.from(cipher).toString('base64');
      const contents = JSON.stringify({ ...file, protection: DPAPI_FORMAT }, null, 2);
      mkdirSync(dirname(path), { recursive: true });
      const release = acquireLockSync(path + '.lock');
      try {
        // Never hold the synchronous lock across an asynchronous OS call.
        const current = snapshot();
        if (current.source !== source || current.raw !== raw) throw new Error('Vault changed during capture');
        const previous = raw === undefined ? undefined : JSON.parse(raw) as SecretsFile;
        const backup = previous && JSON.stringify({ ...previous, secrets: restorableSecrets(previous.secrets) });
        commitSecrets(path, contents, source, backup);
      } finally { release(); }
    },
  };
}

function syncSecretsFileDurability(): void {
  const path = secretsPath();
  if (existsSync(path)) {
    const fileFd = openSecretFileForSync(path);
    try { syncSecretFile(fileFd); }
    finally { closeSync(fileFd); }
  }
  if (process.platform === 'win32') return; // Windows refuses to flush a folder; the file itself is flushed above.
  const dirFd = openSync(dirname(path), 'r');
  try { syncSecretDirectory(dirFd); }
  finally { closeSync(dirFd); }
}

function modifySecretsFile(change: (s: SecretsFile) => boolean, beforeDirectorySync?: () => void): boolean {
  const path = secretsPath();
  mkdirSync(dirname(path), { recursive: true });
  const release = acquireLockSync(`${path}.lock`);
  try {
    const s = readSecretsFile();
    if (!change(s)) return false;
    writeSecretsFile(s, beforeDirectorySync);
    return true;
  } finally {
    release();
  }
}

export function createFileBackend(): SecretBackend & { syncReadable: SyncReadableBackend } {
  const syncReadable: SyncReadableBackend = {
    getSync(id) { assertNotMyInfoId(id); return readSecretsFile().secrets[id]; },
    listSync() { return Object.keys(readSecretsFile().secrets); },
  };
  return {
    id: 'file',
    async get(id) { return syncReadable.getSync(id); },
    async set(id, value) {
      assertSharedSecretId(id);
      modifySecretsFile(s => { s.secrets[id] = value; return true; });
    },
    async delete(id) {
      assertNotMyInfoId(id);
      const remove = (): boolean => modifySecretsFile(s => {
        if (!Object.hasOwn(s.secrets, id)) return false;
        delete s.secrets[id];
        return true;
      });
      if (!isAppSecretId(id)) return remove();
      return withAppSecretLock(appSecretLockKeyForLegacyId(id), async (assertHeld) => {
        if (hasAppSecretEventForId(id)) throw new Error('ELANOUS_APP_SECRET_LEDGER_REQUIRED');
        assertHeld();
        return remove();
      });
    },
    async list() { return syncReadable.listSync(); },
    async isAvailable(): Promise<SecretBackendAvailability> {
      // FileBackend is always available — the file system is part of the
      // OS contract. Returns ok=true even when the file doesn't yet exist
      // (a write will create it).
      return { ok: true };
    },
    syncReadable,
  };
}

export const fileBackend = createFileBackend();
const syncReadable = fileBackend.syncReadable;

/** Convenience for callers that want the raw SecretsFile object (the
 *  pre-PR σ patten). Equivalent to fileBackend + manual file read. */
export function readSecretsFileRaw(): SecretsFile {
  const file = readSecretsFile();
  return { ...file, secrets: withoutMyInfo(file.secrets), ...(file.secretGenerations ? { secretGenerations: withoutMyInfo(file.secretGenerations) } : {}) };
}

export function writeSecretsFileRaw(s: SecretsFile): void {
  if (s.version !== SECRETS_VERSION || !s.secrets || typeof s.secrets !== 'object'
    || Array.isArray(s.secrets) || Object.values(s.secrets).some(value => typeof value !== 'string')) {
    throw new Error('invalid secrets file version or contents');
  }
  for (const id of Object.keys(s.secrets)) assertNotMyInfoId(id);
  const path = secretsPath();
  mkdirSync(dirname(path), { recursive: true });
  const release = acquireLockSync(`${path}.lock`);
  try {
    let current: Record<string, string>;
    try {
      current = readSecretsFile().secrets;
    } catch (error) {
      // Keep the explicit raw recovery path for a corrupt file when no
      // app-secret ledger exists; managed values must still fail closed.
      if (error instanceof SecretFileProtectionError || existsSync(join(dirname(path), 'app-secret-ledger.json'))) throw error;
      current = {};
    }
    const currentCredentialSlots = Object.fromEntries(Object.entries(current).filter(([id]) => id.startsWith('cred:')).sort(([a], [b]) => a.localeCompare(b)));
    const nextCredentialSlots = Object.fromEntries(Object.entries(s.secrets).filter(([id]) => id.startsWith('cred:')).sort(([a], [b]) => a.localeCompare(b)));
    if (JSON.stringify(currentCredentialSlots) !== JSON.stringify(nextCredentialSlots)) {
      throw new Error('ELANOUS_CREDENTIAL_SLOT_WRITER_REQUIRED');
    }
    let existingAppSecrets: Record<string, string>;
    try {
      existingAppSecrets = Object.fromEntries(Object.entries(readSecretsFile().secrets).filter(([id]) => isAppSecretId(id)));
    } catch (error) {
      // Preserve the legacy explicit-recovery path when no app ledger exists.
      // If a ledger exists, the unreadable file may contain live app values.
      if (error instanceof SecretFileProtectionError || existsSync(join(dirname(path), 'app-secret-ledger.json'))) throw error;
      existingAppSecrets = {};
    }
    const nextAppSecrets = Object.fromEntries(Object.entries(s.secrets).filter(([id]) => isAppSecretId(id)));
    if (JSON.stringify(existingAppSecrets) !== JSON.stringify(nextAppSecrets)) throw new Error('ELANOUS_APP_SECRET_LEDGER_REQUIRED');
    const privateSlots = Object.fromEntries(Object.entries(current).filter(([id]) => isMyInfoId(id)));
    writeSecretsFile({ ...s, secrets: { ...s.secrets, ...privateSlots } }, undefined, true);
  } finally {
    release();
  }
}

/** Sync compatibility path for pre-ledger app IDs. Managed IDs are protected by the journal ownership check. */
export function deleteLegacyAppSecretValueSync(id: string): boolean {
  if (!isAppSecretId(id)) throw new Error('ELANOUS_APP_SECRET_ID_REQUIRED');
  return withAppSecretLockSync(appSecretLockKeyForLegacyId(id), () => {
    const path = secretsPath();
    mkdirSync(dirname(path), { recursive: true });
    const release = acquireLockSync(`${path}.lock`);
    try {
      if (hasAppSecretEventForId(id)) throw new Error('ELANOUS_APP_SECRET_LEDGER_REQUIRED');
      const secrets = readSecretsFile();
      if (!Object.hasOwn(secrets.secrets, id)) return false;
      delete secrets.secrets[id];
      writeSecretsFile(secrets);
      return true;
    } finally {
      release();
    }
  });
}

/** Atomically merge imported values under the same lock used by set/rm. */
export function importSecretsFileRaw(
  secrets: Readonly<Record<string, string>>,
  overwrite: boolean,
  expectedConflicts?: readonly string[],
): { imported: boolean; conflicts: string[]; changedSinceConfirmation: boolean } {
  for (const id of Object.keys(secrets)) assertNotMyInfoId(id);
  if (Object.keys(secrets).some(isAppSecretId)) throw new Error('ELANOUS_APP_SECRET_LEDGER_REQUIRED');
  if (Object.keys(secrets).some((id) => id.startsWith('cred:'))) throw new Error('ELANOUS_CREDENTIAL_SLOT_IMPORT_UNSUPPORTED');
  return mergeImportedSecretsLocked(secrets, overwrite, expectedConflicts);
}

/**
 * @internal Encrypted-bundle import path: plain static names plus catalogued static-key `cred:` slots.
 * Rotating login slots (OAuth/refresh) and unknown `cred:` IDs are refused before the lock is taken.
 */
export function importStaticSecretsAndCredentialSlotsRaw(
  secrets: Readonly<Record<string, string>>,
  overwrite: boolean,
  expectedConflicts?: readonly string[],
): { imported: boolean; conflicts: string[]; changedSinceConfirmation: boolean } {
  for (const id of Object.keys(secrets)) assertNotMyInfoId(id);
  if (Object.keys(secrets).some(isAppSecretId)) throw new Error('ELANOUS_APP_SECRET_LEDGER_REQUIRED');
  for (const [id, value] of Object.entries(secrets)) {
    if (!id.startsWith('cred:')) continue;
    assertTransferableStaticCredentialSlotId(id);
    if (typeof value !== 'string' || !value.trim() || value.includes('\0')) throw new Error('ELANOUS_CREDENTIAL_SLOT_VALUE_INVALID');
  }
  return mergeImportedSecretsLocked(secrets, overwrite, expectedConflicts);
}

/** Restores slots from the encrypted HQ config backup without widening generic credential imports. */
export function restoreHqConfigSlots(secrets: Readonly<Record<string, string>>): void {
  for (const [id, value] of Object.entries(secrets)) {
    if (!/^cred:hq-config\.p_[a-f0-9]{64}$/.test(id)
      || typeof value !== 'string' || !value.trim() || value.includes('\0')) {
      throw new Error('invalid HQ config restore slot');
    }
  }
  mergeImportedSecretsLocked(secrets, true);
}

function mergeImportedSecretsLocked(
  secrets: Readonly<Record<string, string>>,
  overwrite: boolean,
  expectedConflicts?: readonly string[],
): { imported: boolean; conflicts: string[]; changedSinceConfirmation: boolean } {
  const path = secretsPath();
  mkdirSync(dirname(path), { recursive: true });
  const release = acquireLockSync(`${path}.lock`);
  try {
    const file = readSecretsFile();
    const conflicts = Object.keys(secrets).filter((id) => Object.hasOwn(file.secrets, id)).sort();
    if (expectedConflicts && (conflicts.length !== expectedConflicts.length
      || conflicts.some((id, index) => id !== [...expectedConflicts].sort()[index]))) {
      return { imported: false, conflicts, changedSinceConfirmation: true };
    }
    if (conflicts.length && !overwrite) return { imported: false, conflicts, changedSinceConfirmation: false };
    Object.assign(file.secrets, secrets);
    writeSecretsFile(file);
    return { imported: true, conflicts, changedSinceConfirmation: false };
  } finally {
    release();
  }
}

/** @internal Atomic batch writer reserved for the canonical credential-slot API. */
export function writeCredentialSlotBatchRaw(values: Readonly<Record<string, string>>, receipt?: { id: string; valueHash: string }): void {
  const entries = Object.entries(values);
  if (entries.length === 0 || entries.some(([, value]) => typeof value !== 'string' || !value.trim() || value.includes('\0'))) {
    throw new Error('ELANOUS_CREDENTIAL_SLOT_BATCH_INVALID');
  }
  for (const [id] of entries) assertCredentialSlotId(id);
  if (receipt && (!/^[a-f0-9]{64}$/.test(receipt.id) || !/^[a-f0-9]{64}$/.test(receipt.valueHash))) {
    throw new Error('ELANOUS_CREDENTIAL_SLOT_RECEIPT_INVALID');
  }
  modifySecretsFile((file) => {
    Object.assign(file.secrets, values);
    if (receipt) file.credentialRegistrationReceipts = { ...file.credentialRegistrationReceipts, [receipt.id]: receipt.valueHash };
    return true;
  });
}

export function hasCredentialRegistrationReceipt(id: string, valueHash: string): boolean {
  if (!/^[a-f0-9]{64}$/.test(id) || !/^[a-f0-9]{64}$/.test(valueHash)) return false;
  return readSecretsFile().credentialRegistrationReceipts?.[id] === valueHash;
}

/** App-scoped mutation API. It owns the lock and durable journal so direct callers cannot bypass them. */
export async function setAppSecretValue(id: string, value: string, testHooks: AppSecretMutationTestHooks = {}): Promise<void> {
  const [namespace, app, name, ...extra] = id.split('/');
  if (namespace !== 'app' || !app || !name || extra.length || appSecretId(app, name) !== id) throw new Error('ELANOUS_APP_SECRET_ID_REQUIRED');
  await withAppSecretLock(app!, async (assertHeld) => {
    await recoverAppSecretEvents(app!, async (secretName, _backend, event) => {
      syncSecretsFileDurability();
      return syncReadable.getSync(event.secretId ?? appSecretId(app!, secretName)) !== undefined;
    }, assertHeld, name);
    assertHeld();
    if (syncReadable.getSync(id) !== undefined) throw new Error('app secret already exists');
    const intent = beginAppSecretEvent(createAppSecretEvent('issued', app!, name!, 'file'));
    assertHeld();
    try {
      modifySecretsFile((secrets) => { secrets.secrets[id] = value; return true; }, testHooks.beforeSecretsDirectorySync);
      assertHeld();
      finishAppSecretEvent(intent.id, 'committed', undefined, testHooks.beforeLedgerDirectorySync, testHooks.beforeLedgerRollback);
    } catch (error) {
      throw error;
    }
  });
}

export async function deleteAppSecretValue(id: string, testHooks: AppSecretMutationTestHooks = {}): Promise<boolean> {
  if (!id.startsWith('app/') || id.length > 512 || /[\u0000-\u001f\u007f]/.test(id)) throw new Error('ELANOUS_APP_SECRET_ID_REQUIRED');
  const app = appSecretLockKeyForLegacyId(id);
  const canonical = id.match(/^app\/([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)\/([A-Z][A-Z0-9_]{0,63})$/);
  const name = canonical?.[2] ?? `LEGACY_${createHash('sha256').update(id).digest('hex').slice(0, 32).toUpperCase()}`;
  return withAppSecretLock(app!, async (assertHeld) => {
    await recoverAppSecretEvents(app!, async (secretName, _backend, event) => {
      syncSecretsFileDurability();
      return syncReadable.getSync(event.secretId ?? appSecretIdForExistingApp(app!, secretName)) !== undefined;
    }, assertHeld, name);
    assertHeld();
    if (syncReadable.getSync(id) === undefined) {
      if (hasCommittedAppSecretRevoke(app!, name!)) {
        testHooks.beforeAbsentStateDurabilitySync?.();
        syncSecretsFileDurability();
        syncAppSecretLedgerDurability();
      }
      return false;
    }
    const intent = beginAppSecretEvent(createAppSecretEvent('revoked', app, name, 'file', id));
    assertHeld();
    testHooks.afterRevokeIntent?.();
    const removed = modifySecretsFile((secrets) => {
      if (!Object.hasOwn(secrets.secrets, id)) return false;
      delete secrets.secrets[id];
      return true;
    }, testHooks.beforeSecretsDirectorySync);
    assertHeld();
    finishAppSecretEvent(intent.id, removed ? 'committed' : 'aborted', undefined, testHooks.beforeLedgerDirectorySync, testHooks.beforeLedgerRollback);
    return removed;
  });
}

/** Revoke one or all app secrets while holding a single app lock across recovery, listing, and deletion. */
export async function revokeAppSecretValues(app: string, name?: string, testHooks: AppSecretMutationTestHooks = {}): Promise<AppSecretRevokeResult> {
  appSecretIdForExistingApp(app, 'LOCK');
  return withAppSecretLock(app, async (assertHeld) => {
    const recovered = await recoverAppSecretEvents(app, async (secretName, _backend, event) => {
      syncSecretsFileDurability();
      return syncReadable.getSync(event.secretId ?? appSecretIdForExistingApp(app, secretName)) !== undefined;
    }, assertHeld, name);
    const recoveredCount = recovered.filter((event) => event.action === 'revoked' && event.state === 'committed'
      && (name === undefined || event.name === name)).length;
    const prefix = `app/${app}/`;
    const targets = name === undefined
      ? syncReadable.listSync().filter((id) => id === `app/${app}` || id.startsWith(prefix))
      : [appSecretIdForExistingApp(app, name)].filter((id) => syncReadable.getSync(id) !== undefined);
    await testHooks.afterRevokeTargetsListed?.();
    let deleted = 0;
    for (const id of targets) {
      assertHeld();
      const secretName = /^[A-Z][A-Z0-9_]{0,63}$/.test(id.slice(prefix.length)) ? id.slice(prefix.length)
        : `LEGACY_${createHash('sha256').update(id).digest('hex').slice(0, 32).toUpperCase()}`;
      const intent = beginAppSecretEvent(createAppSecretEvent('revoked', app, secretName, 'file', id));
      assertHeld();
      testHooks.afterRevokeIntent?.();
      const removed = modifySecretsFile((secrets) => {
        if (!Object.hasOwn(secrets.secrets, id)) return false;
        delete secrets.secrets[id];
        return true;
      }, testHooks.beforeSecretsDirectorySync);
      assertHeld();
      finishAppSecretEvent(intent.id, removed ? 'committed' : 'aborted', undefined, testHooks.beforeLedgerDirectorySync, testHooks.beforeLedgerRollback);
      if (removed) deleted += 1;
    }
    if (targets.length === 0 && hasCommittedAppSecretRevoke(app, name)) {
      syncSecretsFileDurability();
      syncAppSecretLedgerDurability();
    }
    const revoked = recoveredCount + deleted;
    return { revoked, alreadyAbsent: targets.length === 0 && revoked === 0 };
  });
}

/** New kind in the existing vault file, sealed by the desktop app's OS key.
 * The optional outer adapter handles an existing Windows DPAPI file without decrypting unrelated entries.
 * Generic reads and exports exclude this namespace; only desktop main receives the unsealing capability.
 */
export function localMyInfoVault(storage: {
  isEncryptionAvailable(): boolean;
  getSelectedStorageBackend?(): string;
  encryptString(value: string): Buffer;
  decryptString(value: Buffer): string;
}, outer?: WritableDpapi) {
  const path = secretsPath();
  function ready() {
    if (!storage.isEncryptionAvailable() || storage.getSelectedStorageBackend?.() === 'basic_text') throw Error('My details vault is locked or unavailable.');
  }
  function ref(profile: string) {
    if (!validProfile(profile)) throw Error('This value cannot be kept in My details.');
    return MY_INFO_PREFIX + profile;
  }
  function snapshot() {
    ready();
    if (!existsSync(path)) {
      if (existsSync(path + '.bak')) throw Error('My details vault is locked or unavailable.');
      return { raw: undefined, file: defaultSecrets() as SecretsFile & { protection?: string } };
    }
    const raw = readFileSync(path, 'utf8');
    const file = JSON.parse(raw) as SecretsFile & { protection?: string };
    if (file?.version !== SECRETS_VERSION || !file.secrets || typeof file.secrets !== 'object' || Array.isArray(file.secrets)
      || Object.values(file.secrets).some(v => typeof v !== 'string') || (file.protection !== undefined && file.protection !== DPAPI_FORMAT)) throw Error('My details vault is locked or unavailable.');
    return { raw, file };
  }
  async function verify(raw: string | undefined, file: SecretsFile & { protection?: string }, id: string) {
    if (file.protection === DPAPI_FORMAT) {
      if (!outer?.available() || !raw) throw Error('My details vault is locked or unavailable.');
      await parseSecretRef(raw, path, Object.hasOwn(file.secrets, id) ? id : Object.keys(file.secrets)[0] ?? id, () => outer);
    }
  }
  async function read(profile: string) {
    const id = ref(profile), { raw, file } = snapshot();
    await verify(raw, file, id);
    const sealed = file.protection === DPAPI_FORMAT && raw ? await parseSecretRef(raw, path, id, () => outer) : file.secrets[id];
    if (sealed === undefined) return;
    if (!sealed.startsWith('desktop-local:v1:')) throw Error('My details vault is locked or unavailable.');
    const envelope = JSON.parse(sealed.slice('desktop-local:v1:'.length)) as { cipher: string };
    if (typeof envelope.cipher !== 'string') throw Error('My details vault is locked or unavailable.');
    return checkedProfilePayload(storage.decryptString(Buffer.from(envelope.cipher, 'base64')));
  }
  async function change(profile: string, value?: string) {
    const id = ref(profile);
    // Validate before encryption or disk mutation, including callers bypassing the settings service.
    const checked = value === undefined ? undefined : checkedProfilePayload(value);
    const { raw, file } = snapshot();
    await verify(raw, file, id);
    // A first write on Windows must remain compatible with the existing protected browser-field vault.
    if (raw === undefined && outer) {
      if (!outer.available()) throw Error('My details vault is locked or unavailable.');
      file.protection = DPAPI_FORMAT;
    }
    if (checked === undefined) delete file.secrets[id];
    else {
      if (!Object.hasOwn(file.secrets, id) && Object.keys(file.secrets).filter(isMyInfoId).length >= myInfoPolicy.limits.profiles) throw Error('This value cannot be kept in My details.');
      const cipher = storage.encryptString(checked);
      if (!cipher.length) throw Error('My details vault is locked or unavailable.');
      const fields = Object.keys((JSON.parse(checked) as { fields: Record<string, string> }).fields);
      let sealed = 'desktop-local:v1:' + JSON.stringify({ cipher: cipher.toString('base64'), fields });
      if (file.protection === DPAPI_FORMAT) sealed = DPAPI_FORMAT + ':' + Buffer.from(await outer!.protect(Buffer.from(JSON.stringify(sealed)))).toString('base64');
      file.secrets[id] = sealed;
    }
    mkdirSync(dirname(path), { recursive: true });
    const release = acquireLockSync(path + '.lock');
    try {
      if (snapshot().raw !== raw) throw Error('My details vault changed; try again.');
      const backup = recoveryCopy(file);
      commitSecrets(path, JSON.stringify(file, null, 2), raw === undefined ? undefined : path, backup);
    } finally { release(); }
  }
  /** The recovery copy keeps the step before of every other secret; only this kind follows the present file, so that a deleted detail is gone there too. */
  function recoveryCopy(file: SecretsFile & { protection?: string }): string {
    const mine = Object.fromEntries(Object.entries(file.secrets).filter(([id]) => isMyInfoId(id)));
    const fresh = () => JSON.stringify({ ...file, secrets: restorableSecrets(file.secrets) });
    if (!existsSync(path + '.bak')) return fresh();
    let old: SecretsFile & { protection?: string };
    try { old = JSON.parse(readFileSync(path + '.bak', 'utf8')) as typeof old; } catch { return fresh(); }
    // A copy of another shape (made before the file was protected, or a sealed unreadable one) cannot hold this kind: keep it as it is.
    if (!old?.secrets || typeof old.secrets !== 'object' || old.protection !== file.protection) return JSON.stringify(old);
    return JSON.stringify({ ...old, secrets: { ...withoutMyInfo(old.secrets), ...mine } });
  }
  // Redact every OS/file failure before it reaches an error reporter. Refusals carry only a fixed sentence.
  async function guarded<T>(run: () => T | Promise<T>): Promise<T> {
    try { return await run(); }
    catch (e) { throw Error(e instanceof Error && e.message === 'This value cannot be kept in My details.' ? e.message : 'My details vault is locked or unavailable.'); }
  }
  return {
    read: (profile: string) => guarded(() => read(profile)),
    write: (profile: string, value: string) => guarded(() => change(profile, value)),
    remove: (profile: string) => guarded(() => change(profile)),
    list: () => guarded(async () => {
      const { raw, file } = snapshot();
      await verify(raw, file, MY_INFO_PREFIX + 'personal');
      return Object.keys(file.secrets).filter(isMyInfoId).map(id => id.slice(MY_INFO_PREFIX.length));
    }),
  };
}

/** Bun/CLI metadata only: local even when the selected credential backend is a cloud service.
 * This opens the outer file envelope, never the desktop app's sealed profile.
 */
export function localMyInfoPresence(profile: string): { name: string; exists: boolean; fields: Record<string, boolean> } {
  try {
    if (!validProfile(profile)) throw Error('invalid profile');
    const id = MY_INFO_PREFIX + profile;
    const sealed = readSecretsFile().secrets[id];
    let present: string[] = [];
    if (sealed !== undefined) {
      if (!sealed.startsWith('desktop-local:v1:')) throw Error('invalid envelope');
      const parsed = JSON.parse(sealed.slice('desktop-local:v1:'.length)) as { fields: unknown };
      if (!Array.isArray(parsed.fields) || !parsed.fields.every(f => typeof f === 'string' && Object.hasOwn(myInfoPolicy.fields, f))) throw Error('invalid metadata');
      present = parsed.fields;
    }
    return { name: id, exists: sealed !== undefined, fields: Object.fromEntries(Object.keys(myInfoPolicy.fields).map(f => [f, present.includes(f)])) };
  } catch { throw Error('My details vault is locked or unavailable.'); }
}
