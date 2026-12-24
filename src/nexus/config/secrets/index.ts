import { assertNotMyInfoId } from '../../../browser-shared/my-info-policy.js';
// NEXUS · Secret backend public API (Phase N-3.5 PR σ)
//
// Single import surface for callers. The legacy `src/nexus/config/secrets.ts`
// module re-exports the same accessors so existing consumers stay
// unchanged.
//
// Two access shapes:
//   - **Async**: getSecretAsync / setSecretAsync / deleteSecretAsync /
//     listSecretIdsAsync — works with every backend.
//   - **Sync** (legacy / hot-path): getSecret / setSecret / deleteSecret /
//     listSecretIds — only the file backend supports sync; cloud
//     backends throw a helpful error pointing at the async API.

import {
  currentBackend,
  currentBackendId,
} from './registry.js';
import { deleteAppSecretValue, deleteLegacyAppSecretValueSync, importStaticSecretsAndCredentialSlotsRaw, setAppSecretValue } from './file-backend.js';
import { appSecretId } from './app-secret-ledger.js';
import { assertSharedSecretId } from './types.js';
import { hasAppSecretEventForId } from './app-secret-ledger.js';
import { assertCredentialSlotId, assertTransferableStaticCredentialSlotId } from './cred-slot-schema.js';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { effectiveInstanceRoot, prodInstanceRoot } from '../../../instance/resolve.js';
import { SERVICE_KEY_CATALOG } from '../../../setup/service-key-catalog.js';
import { resolveStaticLeaseCopy } from '../../../secret/static-lease-consumer.js';

export * from './types.js';
export {
  registerBackend,
  getBackend,
  listBackendIds,
  currentBackend,
  currentBackendId,
  useBackend,
  selectBackendFromConfig,
  resetBackendRegistry,
} from './registry.js';
export * from './cred-slots.js';

export interface GithubMirrorCredential { readonly repository: string; readonly token: string }

export function canonicalGithubRepository(repository: string): string {
  if (!/^[A-Za-z0-9][A-Za-z0-9_.-]{0,99}\/[A-Za-z0-9][A-Za-z0-9_.-]{0,99}$/.test(repository)
    || repository.split('/').some((part) => part === '.' || part === '..')) {
    throw new Error('ELANOUS_GITHUB_MIRROR_REPOSITORY_INVALID');
  }
  return repository.toLowerCase();
}

/** App-owned, ledger-backed token binding; the repository is checked again at push time. */
export async function registerGithubMirrorCredentialAsync(appSlug: string, credential: GithubMirrorCredential): Promise<void> {
  const id = appSecretId(appSlug, 'GITHUB_MIRROR_TOKEN');
  const repository = canonicalGithubRepository(credential.repository);
  if (!credential.token.trim() || /[\r\n\0]/.test(credential.token)) throw new Error('ELANOUS_GITHUB_MIRROR_TOKEN_INVALID');
  if (currentBackendId() !== 'file') throw new Error('ELANOUS_GITHUB_MIRROR_BACKEND_UNSUPPORTED');
  await setAppSecretValue(id, JSON.stringify({ version: 1, repository, token: credential.token }));
}

export async function readGithubMirrorCredentialAsync(appSlug: string): Promise<GithubMirrorCredential | undefined> {
  if (currentBackendId() !== 'file') throw new Error('ELANOUS_GITHUB_MIRROR_BACKEND_UNSUPPORTED');
  const raw = await getSecretAsync(appSecretId(appSlug, 'GITHUB_MIRROR_TOKEN'));
  if (raw === undefined) return undefined;
  try {
    const value = JSON.parse(raw) as Record<string, unknown>;
    if (value.version !== 1 || typeof value.repository !== 'string' || typeof value.token !== 'string'
      || canonicalGithubRepository(value.repository) !== value.repository || !value.token.trim()
      || /[\r\n\0]/.test(value.token)) throw new Error('invalid');
    return { repository: value.repository, token: value.token };
  } catch { throw new Error('ELANOUS_GITHUB_MIRROR_CREDENTIAL_CORRUPT'); }
}

export async function revokeGithubMirrorCredentialAsync(appSlug: string): Promise<boolean> {
  if (currentBackendId() !== 'file') throw new Error('ELANOUS_GITHUB_MIRROR_BACKEND_UNSUPPORTED');
  return deleteAppSecretValue(appSecretId(appSlug, 'GITHUB_MIRROR_TOKEN'));
}
export {
  readSecretsFileRaw as readSecrets,
  writeSecretsFileRaw as writeSecrets,
  importSecretsFileRaw,
} from './file-backend.js';

export const MEMBER_VAULT_SECRET_PREFIX = 'member-vault/';

export function isMemberVaultSecretId(id: string): boolean {
  return id.startsWith(MEMBER_VAULT_SECRET_PREFIX);
}

export function assertNotMemberVaultSecretId(id: string): void {
  if (isMemberVaultSecretId(id)) throw new Error('ELANOUS_MEMBER_VAULT_SERVICE_REQUIRED');
}

// ---------------------------------------------------------------------------
// Async API — the recommended path for new callers
// ---------------------------------------------------------------------------

export async function getSecretAsync(id: string): Promise<string | undefined> {
  assertNotMyInfoId(id);
  assertNotMemberVaultSecretId(id);
  // A confirmed absence in the selected store may be supplied by a host's
  // static vault lease. Store read errors still propagate; they are not absence.
  const stored = await currentBackend().get(id);
  if (stored !== undefined || !id.startsWith('cred:')) return stored;
  const item = SERVICE_KEY_CATALOG.find(candidate => candidate.kind === 'api-key'
    && candidate.storeIds?.includes(id));
  if (!item) return undefined;
  // Multi-slot catalog rows pair each store ID with the env name at the same
  // index. Never use another slot's lease when a row is missing that pairing.
  const slotIndex = item.storeIds!.indexOf(id);
  if (item.storeIds!.length !== item.envNames.length) return undefined;
  const envName = item.envNames[slotIndex];
  if (!envName) return undefined;
  const cacheName = envName.toLowerCase();
  const cacheDir = process.env.ELANOUS_KEY_CACHE_DIR?.trim() || join(homedir(), '.cache');
  const leased = resolveStaticLeaseCopy(cacheName, {
    roots: [effectiveInstanceRoot(), prodInstanceRoot()],
    cacheFilePath: resolve(cacheDir, cacheName),
  });
  if (!leased) return undefined;
  if (leased.lease.id !== item.id) throw new Error('ELANOUS_STATIC_LEASE_SLOT_MISMATCH');
  return leased.value;
}

export async function setSecretAsync(id: string, value: string): Promise<void> {
  assertSharedSecretId(id);
  assertNotMyInfoId(id);
  assertNotMemberVaultSecretId(id);
  if (id.startsWith('cred:')) {
    assertCredentialSlotId(id);
    throw new Error('ELANOUS_CREDENTIAL_SLOT_WRITER_REQUIRED');
  }
  await currentBackend().set(id, value);
}

export async function deleteSecretAsync(id: string): Promise<boolean> {
  assertNotMyInfoId(id);
  assertNotMemberVaultSecretId(id);
  if (id.startsWith('cred:')) {
    assertCredentialSlotId(id);
    throw new Error('ELANOUS_CREDENTIAL_SLOT_WRITER_REQUIRED');
  }
  if (id.startsWith('app/') && hasAppSecretEventForId(id)) throw new Error('ELANOUS_APP_SECRET_LEDGER_REQUIRED');
  return currentBackend().delete(id);
}

export async function listSecretIdsAsync(): Promise<string[]> {
  return (await currentBackend().list()).filter((id) => !isMemberVaultSecretId(id));
}

/** Imports need a storage-level lock so confirmed name conflicts cannot race with another writer. */
export async function importSecretBatchAsync(
  secrets: Readonly<Record<string, string>>,
  overwrite: boolean,
  expectedConflicts?: readonly string[],
): Promise<{ imported: boolean; conflicts: string[]; changedSinceConfirmation: boolean }> {
  if (currentBackendId() !== 'file') throw new Error('ELANOUS_IMPORT_BACKEND_UNSUPPORTED');
  // App-scoped credentials require their lifecycle ledger; bulk import must not
  // create or overwrite values outside that audited path.
  if (Object.keys(secrets).some((id) => id.startsWith('app/'))) throw new Error('ELANOUS_APP_SECRET_IMPORT_UNSUPPORTED');
  if (Object.keys(secrets).some(isMemberVaultSecretId)) throw new Error('ELANOUS_MEMBER_VAULT_IMPORT_UNSUPPORTED');
  // Catalogued static API key slots (cred:firecrawl.api_key …) move host-to-host in the encrypted bundle.
  // Rotating login slots (OAuth/refresh — codex, Claude) stay owner-only and are refused with their own code;
  // unknown cred: IDs keep ELANOUS_CREDENTIAL_SLOT_IMPORT_UNSUPPORTED. Checked before any write.
  for (const id of Object.keys(secrets)) if (id.startsWith('cred:')) assertTransferableStaticCredentialSlotId(id);
  return importStaticSecretsAndCredentialSlotsRaw(secrets, overwrite, expectedConflicts);
}

// ---------------------------------------------------------------------------
// Sync API — legacy compat. Only file backend supports it.
// ---------------------------------------------------------------------------

function syncOrThrow() {
  const b = currentBackend();
  if (!b.syncReadable) {
    throw new Error(
      `current secret backend '${currentBackendId()}' does not support sync access; use the async API (getSecretAsync etc.)`,
    );
  }
  return b;
}

export function getSecret(id: string): string | undefined {
  assertNotMyInfoId(id);
  assertNotMemberVaultSecretId(id);
  return syncOrThrow().syncReadable!.getSync(id);
}

export function listSecretIds(): string[] {
  return syncOrThrow().syncReadable!.listSync().filter((id) => !isMemberVaultSecretId(id));
}

/** Sync set/delete — file backend only. Backed by the underlying file
 *  read/write so it stays compat with the pre-PR σ semantics. */
export function setSecret(id: string, value: string): string {
  assertSharedSecretId(id);
  assertNotMyInfoId(id);
  assertNotMemberVaultSecretId(id);
  if (id.startsWith('cred:')) {
    assertCredentialSlotId(id);
    throw new Error('ELANOUS_CREDENTIAL_SLOT_WRITER_REQUIRED');
  }
  // Use the async backend's set under the hood (file backend's set is
  // synchronous internally · the await resolves immediately).
  void currentBackend().set(id, value);
  return id;
}

export function deleteSecret(id: string): boolean {
  assertNotMyInfoId(id);
  assertNotMemberVaultSecretId(id);
  // Probe sync first (file backend); if not supported, fail loud.
  const b = syncOrThrow();
  if (id.startsWith('cred:')) {
    assertCredentialSlotId(id);
    throw new Error('ELANOUS_CREDENTIAL_SLOT_WRITER_REQUIRED');
  }
  if (id.startsWith('app/')) {
    if (hasAppSecretEventForId(id)) throw new Error('ELANOUS_APP_SECRET_LEDGER_REQUIRED');
    return deleteLegacyAppSecretValueSync(id);
  }
  const exists = b.syncReadable!.getSync(id) !== undefined;
  if (!exists) return false;
  void currentBackend().delete(id);
  return true;
}
