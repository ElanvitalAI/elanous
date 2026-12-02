/**
 * Client-side encrypted memory backup, clean-machine restore, and recall-parity
 * verification for MEM-CLOUD-RESTORE-RECALL-PARITY.
 *
 * Server storage only ever sees EncryptedMemberBackup ciphertext envelopes
 * tagged with dataKind from graphs/policies/mem-cloud-restore-recall-parity.yaml.
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse as parseYaml } from 'yaml';
import {
  buildMemoryInjection,
  listMemories,
  readIndex,
  rebuildIndex,
  searchMemories,
  writeFileDurable,
  type InjectOpts,
} from '../../memory.js';
import {
  decryptMemberBackup,
  encryptMemberBackup,
  type BackupSenderKeyPair,
  type EncryptedMemberBackup,
} from './cloud-backup-e2e.js';

export interface MemoryCloudRestorePolicy {
  readonly schemaVersion: number;
  readonly policyId: string;
  readonly dataKind: string;
  readonly bundleFormatVersion: number;
  readonly requireEmptyTargetDir: boolean;
  readonly rebuildIndexOnRestore: boolean;
  readonly includeIndexInBundle: boolean;
  readonly allowedFileExtension: string;
  readonly ignoredFilenames: readonly string[];
  readonly minParityQueries: number;
  readonly verifyInjectionParity: boolean;
}

export interface MemoryBackupFileEntry {
  readonly filename: string;
  readonly content: string;
  readonly sha256: string;
}

export interface MemoryBackupBundle {
  readonly version: number;
  readonly dataKind: string;
  readonly fileCount: number;
  readonly bundleSha256: string;
  readonly files: readonly MemoryBackupFileEntry[];
}

export interface EncryptedMemoryStoreBackup {
  readonly envelope: EncryptedMemberBackup;
  readonly bundle: MemoryBackupBundle;
}

export interface MemoryRestoreResult {
  readonly id: string;
  readonly generation: number;
  readonly dataKind: string;
  readonly restoredFiles: readonly string[];
  readonly bundleSha256: string;
  readonly indexRebuilt: boolean;
}

export interface MemoryRecallQueryParity {
  readonly query: string;
  readonly matched: boolean;
  readonly sourceHitIds: readonly string[];
  readonly restoredHitIds: readonly string[];
  readonly sourceScores: readonly number[];
  readonly restoredScores: readonly number[];
  readonly injectionMatched: boolean;
  readonly sourceInjectedIds: readonly string[];
  readonly restoredInjectedIds: readonly string[];
}

export interface MemoryRecallParityReceipt {
  readonly ok: boolean;
  readonly policyId: string;
  readonly queryCount: number;
  readonly matchedCount: number;
  readonly storeEntryCountSource: number;
  readonly storeEntryCountRestored: number;
  readonly indexMatched: boolean;
  readonly queries: readonly MemoryRecallQueryParity[];
  readonly receiptSha256: string;
}

const THIS_DIR = dirname(fileURLToPath(import.meta.url));
const DEFAULT_POLICY_PATH = resolve(
  THIS_DIR,
  '../../../graphs/policies/mem-cloud-restore-recall-parity.yaml',
);

const sha256Hex = (value: string): string =>
  createHash('sha256').update(value, 'utf8').digest('hex');

function assertNonEmptyString(value: unknown, label: string): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new Error(`MEMORY_CLOUD_POLICY_INVALID:${label}`);
  }
  return value.trim();
}

function assertPositiveSafeInt(value: unknown, label: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || Math.sign(value) !== 1) {
    throw new Error(`MEMORY_CLOUD_POLICY_INVALID:${label}`);
  }
  return value;
}

function assertBoolean(value: unknown, label: string): boolean {
  if (typeof value !== 'boolean') {
    throw new Error(`MEMORY_CLOUD_POLICY_INVALID:${label}`);
  }
  return value;
}

export function loadMemoryCloudRestorePolicy(
  policyPath: string = DEFAULT_POLICY_PATH,
): MemoryCloudRestorePolicy {
  if (!existsSync(policyPath)) {
    throw new Error(`MEMORY_CLOUD_POLICY_MISSING:${policyPath}`);
  }
  const parsed: unknown = parseYaml(readFileSync(policyPath, 'utf8'));
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('MEMORY_CLOUD_POLICY_INVALID:root');
  }
  const raw = parsed as Record<string, unknown>;
  if (!Array.isArray(raw.ignoredFilenames) || !raw.ignoredFilenames.every((x) => typeof x === 'string')) {
    throw new Error('MEMORY_CLOUD_POLICY_INVALID:ignoredFilenames');
  }
  return {
    schemaVersion: assertPositiveSafeInt(raw.schemaVersion, 'schemaVersion'),
    policyId: assertNonEmptyString(raw.policyId, 'policyId'),
    dataKind: assertNonEmptyString(raw.dataKind, 'dataKind'),
    bundleFormatVersion: assertPositiveSafeInt(raw.bundleFormatVersion, 'bundleFormatVersion'),
    requireEmptyTargetDir: assertBoolean(raw.requireEmptyTargetDir, 'requireEmptyTargetDir'),
    rebuildIndexOnRestore: assertBoolean(raw.rebuildIndexOnRestore, 'rebuildIndexOnRestore'),
    includeIndexInBundle: assertBoolean(raw.includeIndexInBundle, 'includeIndexInBundle'),
    allowedFileExtension: assertNonEmptyString(raw.allowedFileExtension, 'allowedFileExtension'),
    ignoredFilenames: Object.freeze([...raw.ignoredFilenames]),
    minParityQueries: assertPositiveSafeInt(raw.minParityQueries, 'minParityQueries'),
    verifyInjectionParity: assertBoolean(raw.verifyInjectionParity, 'verifyInjectionParity'),
  };
}

function isSafeMemoryFilename(filename: string, policy: MemoryCloudRestorePolicy): boolean {
  if (!filename || filename.trim() !== filename) return false;
  if (filename.includes('/') || filename.includes('\\') || filename.includes('\0')) return false;
  if (filename === '.' || filename === '..' || filename.includes('..')) return false;
  if (!filename.endsWith(policy.allowedFileExtension)) return false;
  if (!policy.includeIndexInBundle && policy.ignoredFilenames.includes(filename)) return false;
  return true;
}

function canonicalFilesDigest(files: readonly MemoryBackupFileEntry[]): string {
  return sha256Hex(JSON.stringify(files.map((f) => [f.filename, f.sha256])));
}

/** Deterministically pack all curated memory markdown cards from sourceRoot into a verified bundle. */
export function packMemoryStoreBundle(
  sourceRoot: string,
  policy: MemoryCloudRestorePolicy = loadMemoryCloudRestorePolicy(),
): MemoryBackupBundle {
  if (!existsSync(sourceRoot)) {
    throw new Error('MEMORY_BACKUP_SOURCE_MISSING');
  }
  const ignored = new Set(policy.ignoredFilenames);
  const filenames = readdirSync(sourceRoot)
    .filter((name) => {
      if (!name.endsWith(policy.allowedFileExtension)) return false;
      if (!policy.includeIndexInBundle && ignored.has(name)) return false;
      return true;
    })
    .sort((a, b) => a.localeCompare(b));

  const files: MemoryBackupFileEntry[] = filenames.map((filename) => {
    if (!isSafeMemoryFilename(filename, policy)) {
      throw new Error(`MEMORY_BACKUP_UNSAFE_FILENAME:${filename}`);
    }
    const content = readFileSync(join(sourceRoot, filename), 'utf8');
    return {
      filename,
      content,
      sha256: sha256Hex(content),
    };
  });

  return {
    version: policy.bundleFormatVersion,
    dataKind: policy.dataKind,
    fileCount: files.length,
    bundleSha256: canonicalFilesDigest(files),
    files,
  };
}

function parseAndVerifyBundle(
  plaintext: Uint8Array,
  policy: MemoryCloudRestorePolicy,
): MemoryBackupBundle {
  let raw: unknown;
  try {
    raw = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(plaintext));
  } catch {
    throw new Error('MEMORY_RESTORE_BUNDLE_INVALID');
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('MEMORY_RESTORE_BUNDLE_INVALID');
  }
  const candidate = raw as Record<string, unknown>;
  if (
    candidate.version !== policy.bundleFormatVersion
    || candidate.dataKind !== policy.dataKind
    || typeof candidate.fileCount !== 'number'
    || !Number.isSafeInteger(candidate.fileCount)
    || typeof candidate.bundleSha256 !== 'string'
    || !Array.isArray(candidate.files)
    || candidate.files.length !== candidate.fileCount
  ) {
    throw new Error('MEMORY_RESTORE_BUNDLE_INVALID');
  }

  const seen = new Set<string>();
  const verifiedFiles: MemoryBackupFileEntry[] = [];
  for (const item of candidate.files) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw new Error('MEMORY_RESTORE_BUNDLE_INVALID');
    }
    const f = item as Record<string, unknown>;
    if (
      typeof f.filename !== 'string'
      || typeof f.content !== 'string'
      || typeof f.sha256 !== 'string'
      || !isSafeMemoryFilename(f.filename, policy)
      || seen.has(f.filename)
      || sha256Hex(f.content) !== f.sha256
    ) {
      throw new Error('MEMORY_RESTORE_BUNDLE_INVALID');
    }
    seen.add(f.filename);
    verifiedFiles.push({
      filename: f.filename,
      content: f.content,
      sha256: f.sha256,
    });
  }

  const sorted = [...verifiedFiles].sort((a, b) => a.filename.localeCompare(b.filename));
  if (canonicalFilesDigest(sorted) !== candidate.bundleSha256) {
    throw new Error('MEMORY_RESTORE_BUNDLE_INVALID');
  }

  return {
    version: policy.bundleFormatVersion,
    dataKind: policy.dataKind,
    fileCount: sorted.length,
    bundleSha256: candidate.bundleSha256,
    files: sorted,
  };
}

/** Client only: pack memory store and encrypt into an EncryptedMemberBackup envelope tagged with dataKind='memory'. */
export async function encryptMemoryStoreBackup(
  sourceRoot: string,
  recoveryPublicKey: Uint8Array,
  sender: BackupSenderKeyPair,
  input: { id?: string; generation?: number; policy?: MemoryCloudRestorePolicy } = {},
): Promise<EncryptedMemoryStoreBackup> {
  const policy = input.policy ?? loadMemoryCloudRestorePolicy();
  const bundle = packMemoryStoreBundle(sourceRoot, policy);
  const plaintext = new Uint8Array(Buffer.from(JSON.stringify(bundle), 'utf8'));
  const envelope = await encryptMemberBackup(plaintext, recoveryPublicKey, sender, {
    ...(input.id ? { id: input.id } : {}),
    ...(input.generation !== undefined ? { generation: input.generation } : {}),
    dataKind: policy.dataKind,
  });
  return { envelope, bundle };
}

/** Client only: decrypt verified memory envelope, restore into an empty target root, and rebuild MEMORY.md index. */
export async function restoreMemoryStoreBackup(
  value: unknown,
  targetRoot: string,
  recovery: { publicKey: Uint8Array; secretKey: Uint8Array },
  expected: {
    id: string;
    minGeneration: number;
    trustedSenderPublicKey: Uint8Array;
    policy?: MemoryCloudRestorePolicy;
  },
): Promise<MemoryRestoreResult> {
  const policy = expected.policy ?? loadMemoryCloudRestorePolicy();

  if (policy.requireEmptyTargetDir && existsSync(targetRoot)) {
    const existing = readdirSync(targetRoot).filter((name) => name.endsWith(policy.allowedFileExtension));
    if (existing.length !== 0) {
      throw new Error('MEMORY_RESTORE_TARGET_NOT_EMPTY');
    }
  }

  if (value && typeof value === 'object' && !Array.isArray(value)) {
    const maybeKind = (value as Record<string, unknown>).dataKind;
    if (maybeKind !== undefined && maybeKind !== policy.dataKind) {
      throw new Error('MEMORY_RESTORE_KIND_MISMATCH');
    }
  }

  const plaintext = await decryptMemberBackup(value, recovery, {
    id: expected.id,
    minGeneration: expected.minGeneration,
    trustedSenderPublicKey: expected.trustedSenderPublicKey,
  });
  const envelope = value as EncryptedMemberBackup;
  const bundle = parseAndVerifyBundle(plaintext, policy);

  mkdirSync(targetRoot, { recursive: true });
  const restoredFiles: string[] = [];
  for (const file of bundle.files) {
    writeFileDurable(join(targetRoot, file.filename), file.content);
    restoredFiles.push(file.filename);
  }
  if (policy.rebuildIndexOnRestore) {
    rebuildIndex(targetRoot);
  }

  return {
    id: envelope.id,
    generation: envelope.generation,
    dataKind: bundle.dataKind,
    restoredFiles,
    bundleSha256: bundle.bundleSha256,
    indexRebuilt: policy.rebuildIndexOnRestore,
  };
}

function equalArrays<T>(left: readonly T[], right: readonly T[]): boolean {
  return left.length === right.length && left.every((val, idx) => val === right[idx]);
}

/**
 * Verify that recall results on a restored memory store match the source store 100%
 * across at least policy.minParityQueries queries, returning a deterministic receipt.
 */
export function verifyMemoryRecallParity(
  sourceRoot: string,
  restoredRoot: string,
  queries: readonly string[],
  opts: { policy?: MemoryCloudRestorePolicy; injectOpts?: InjectOpts } = {},
): MemoryRecallParityReceipt {
  const policy = opts.policy ?? loadMemoryCloudRestorePolicy();
  if (queries.length < policy.minParityQueries) {
    throw new Error(`MEMORY_PARITY_INSUFFICIENT_QUERIES:${queries.length}<${policy.minParityQueries}`);
  }

  const sourceEntries = listMemories({}, sourceRoot);
  const restoredEntries = listMemories({}, restoredRoot);
  const storeEntriesMatched = equalArrays(
    sourceEntries.map((e) => e.id),
    restoredEntries.map((e) => e.id),
  );
  const indexMatched = readIndex(sourceRoot) === readIndex(restoredRoot);

  const queryRows: MemoryRecallQueryParity[] = queries.map((query) => {
    const sourceHits = searchMemories(query, {}, sourceRoot);
    const restoredHits = searchMemories(query, {}, restoredRoot);
    const sourceHitIds = sourceHits.map((h) => h.entry.id);
    const restoredHitIds = restoredHits.map((h) => h.entry.id);
    const sourceScores = sourceHits.map((h) => h.score);
    const restoredScores = restoredHits.map((h) => h.score);

    const hitsMatched = equalArrays(sourceHitIds, restoredHitIds) && equalArrays(sourceScores, restoredScores);

    let injectionMatched = true;
    let sourceInjectedIds: readonly string[] = [];
    let restoredInjectedIds: readonly string[] = [];
    if (policy.verifyInjectionParity) {
      const sourceInj = buildMemoryInjection(query, opts.injectOpts, sourceRoot);
      const restoredInj = buildMemoryInjection(query, opts.injectOpts, restoredRoot);
      sourceInjectedIds = sourceInj.injectedIds;
      restoredInjectedIds = restoredInj.injectedIds;
      injectionMatched = equalArrays(sourceInj.injectedIds, restoredInj.injectedIds)
        && equalArrays(sourceInj.pinnedIds ?? [], restoredInj.pinnedIds ?? [])
        && sourceInj.block === restoredInj.block;
    }

    return {
      query,
      matched: hitsMatched && injectionMatched,
      sourceHitIds,
      restoredHitIds,
      sourceScores,
      restoredScores,
      injectionMatched,
      sourceInjectedIds,
      restoredInjectedIds,
    };
  });

  const matchedCount = queryRows.filter((row) => row.matched).length;
  const ok = storeEntriesMatched && indexMatched && matchedCount === queryRows.length;
  const receiptSha256 = sha256Hex(JSON.stringify({
    ok,
    policyId: policy.policyId,
    storeEntryCountSource: sourceEntries.length,
    storeEntryCountRestored: restoredEntries.length,
    indexMatched,
    queries: queryRows,
  }));

  return {
    ok,
    policyId: policy.policyId,
    queryCount: queryRows.length,
    matchedCount,
    storeEntryCountSource: sourceEntries.length,
    storeEntryCountRestored: restoredEntries.length,
    indexMatched,
    queries: queryRows,
    receiptSha256,
  };
}
