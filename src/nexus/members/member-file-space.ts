// MEMBER-FILE-SPACE-OWNERSHIP (0.4.17 · P1):
// Enforces member file space ownership, GCS/local `members/<handle>/{private,public}` layout,
// test-account isolated bucket separation, cross-member access denial, and immediate severance
// of space access & share links upon handle change or account deletion (fail-closed).

import {
  createObjectStore,
  memberObjectKey,
  resolveMemberBucket,
  type MemberFileVisibility,
  type ObjectStore,
  type ObjectStoreDeps,
  type PutOptions,
  type StorageConfig,
} from '../../storage/object-store.js';
import { memberShareOriginalCreatedAt, resolveMemberShareLink, type MemberShareLedger } from '../../storage/member-share-link.js';
import { readMemberShareObject, type MemberShareReadResult } from '../../storage/member-share-read.js';
import type { MemberFileSpaceRecord, MemberStore } from './member-store.js';

export interface MemberFileSpaceAccessInput {
  readonly memberStore: MemberStore;
  readonly storageConfig: StorageConfig;
  readonly authenticatedMemberId: string;
  readonly handle: string;
  readonly visibility: MemberFileVisibility;
  readonly relPath: string;
}

export interface AuthorizedMemberFileTarget {
  readonly space: MemberFileSpaceRecord;
  readonly objectKey: string;
  readonly bucket: string;
  readonly isolatedBucket: boolean;
  readonly visibility: MemberFileVisibility;
}

/**
 * Authorize a member's access to `members/<handle>/{private,public}/<relPath>`.
 * Fail-closed on: missing auth, inactive/deleted member, missing/revoked space (handle-changed
 * or member-deleted), cross-member access, invalid path, or missing/colliding test bucket.
 */
export function assertMemberFileSpaceOwnerAccess(input: MemberFileSpaceAccessInput): AuthorizedMemberFileTarget {
  const caller = input.authenticatedMemberId?.trim();
  if (!caller) throw new Error('member file space access denied: unauthenticated');
  if (!input.memberStore.activeForAuth(caller)) {
    throw new Error('member file space access denied: member inactive or deleted');
  }
  const space = input.memberStore.fileSpaceForHandle(input.handle);
  if (!space) {
    throw new Error('member file space access denied: space not found');
  }
  if (space.status !== 'active') {
    throw new Error(`member file space revoked (${space.revokedReason ?? 'inactive'})`);
  }
  if (space.memberId !== caller) {
    throw new Error('member file space access denied: cross-member access forbidden');
  }
  const objectKey = memberObjectKey(space.handle, input.visibility, input.relPath);
  const resolved = resolveMemberBucket(input.storageConfig, input.visibility, {
    isolatedTestAccount: space.bucketIsolation === 'test-isolated',
  });
  return {
    space,
    objectKey,
    bucket: resolved.bucket,
    isolatedBucket: resolved.isolated,
    visibility: input.visibility,
  };
}

function createScopedStoreForTarget(
  storageConfig: StorageConfig,
  target: AuthorizedMemberFileTarget,
  deps?: ObjectStoreDeps,
): ObjectStore {
  const scopedConfig: StorageConfig = {
    ...storageConfig,
    ...(target.visibility === 'public'
      ? { publicBucket: target.bucket }
      : { bucket: target.bucket }),
  };
  return createObjectStore(scopedConfig, deps);
}

export interface MemberFileReceipt {
  readonly memberId: string;
  readonly handle: string;
  readonly bucket: string;
  readonly isolatedBucket: boolean;
  readonly objectKey: string;
  readonly generation?: string;
}

/** Write a file into the caller's own active member file space, enforcing isolated bucket routing. */
export function writeMemberFileInSpace(
  input: MemberFileSpaceAccessInput & {
    readonly body: string | Uint8Array;
    readonly putOptions?: Omit<PutOptions, 'public'>;
    readonly storeDeps?: ObjectStoreDeps;
  },
): MemberFileReceipt {
  const target = assertMemberFileSpaceOwnerAccess(input);
  const store = createScopedStoreForTarget(input.storageConfig, target, input.storeDeps);
  store.put(target.objectKey, input.body, {
    ...input.putOptions,
    public: target.visibility === 'public',
  });
  const head = store.head(target.objectKey);
  return {
    memberId: target.space.memberId,
    handle: target.space.handle,
    bucket: target.bucket,
    isolatedBucket: target.isolatedBucket,
    objectKey: target.objectKey,
    ...(head.generation ? { generation: head.generation } : {}),
  };
}

/** Read a file from the caller's own active member file space to `localPath`. */
export function readMemberFileInSpace(
  input: MemberFileSpaceAccessInput & {
    readonly localPath: string;
    readonly generation?: string;
    readonly storeDeps?: ObjectStoreDeps;
  },
): MemberFileReceipt {
  const target = assertMemberFileSpaceOwnerAccess(input);
  const store = createScopedStoreForTarget(input.storageConfig, target, input.storeDeps);
  store.get(target.objectKey, input.localPath, input.generation ? { generation: input.generation } : undefined);
  const head = store.head(target.objectKey);
  return {
    memberId: target.space.memberId,
    handle: target.space.handle,
    bucket: target.bucket,
    isolatedBucket: target.isolatedBucket,
    objectKey: target.objectKey,
    ...(head.generation ? { generation: head.generation } : {}),
  };
}

/** List keys under the caller's own active member file space visibility root. */
export function listMemberFilesInSpace(input: {
  readonly memberStore: MemberStore;
  readonly storageConfig: StorageConfig;
  readonly authenticatedMemberId: string;
  readonly handle: string;
  readonly visibility: MemberFileVisibility;
  readonly storeDeps?: ObjectStoreDeps;
}): { readonly bucket: string; readonly isolatedBucket: boolean; readonly keys: string[] } {
  const target = assertMemberFileSpaceOwnerAccess({
    ...input,
    relPath: 'probe',
  });
  const store = createScopedStoreForTarget(input.storageConfig, target, input.storeDeps);
  const prefix = target.visibility === 'public' ? target.space.publicPrefix : target.space.privatePrefix;
  return {
    bucket: target.bucket,
    isolatedBucket: target.isolatedBucket,
    keys: store.list(`${prefix}/`),
  };
}

/** Extract the handle segment from a validated `members/<handle>/{private,public}/...` object key. */
export function handleFromMemberObjectKey(objectKey: string): string {
  const parts = objectKey.split('/');
  if (parts.length < 4 || parts[0] !== 'members' || (parts[2] !== 'private' && parts[2] !== 'public')) {
    throw new Error('invalid member share object key layout');
  }
  return parts[1]!;
}

/**
 * Resolve and read a member share link ONLY while the owning member and handle file space remain active.
 * Any handle change or account deletion immediately severs the link (fail-closed) before object read.
 */
export function readMemberShareObjectInSpace(input: {
  readonly memberStore: MemberStore;
  readonly storageConfig: StorageConfig;
  readonly ledger: MemberShareLedger;
  readonly token: string;
  readonly authenticatedMemberId: string;
  readonly now: number;
  readonly localPath: string;
  readonly storeDeps?: ObjectStoreDeps;
}): MemberShareReadResult & { readonly bucket: string; readonly isolatedBucket: boolean } {
  const caller = input.authenticatedMemberId?.trim();
  if (!caller) throw new Error('member share access denied: unauthenticated');
  if (!input.memberStore.activeForAuth(caller)) {
    throw new Error('member share severed: caller inactive or deleted');
  }
  const resolved = resolveMemberShareLink(input.ledger, input.token, { now: input.now });
  const handle = handleFromMemberObjectKey(resolved.objectKey);
  const visibility: MemberFileVisibility = resolved.objectKey.split('/')[2] === 'public' ? 'public' : 'private';
  const space = input.memberStore.fileSpaceForHandle(handle);
  if (!space || space.status !== 'active') {
    throw new Error(`member share severed: file space revoked (${space?.revokedReason ?? 'missing'})`);
  }
  if (space.revokedAt !== null) {
    const activatedAt = Date.parse(space.createdAt);
    if (!Number.isFinite(activatedAt) || memberShareOriginalCreatedAt(input.ledger, input.token, input.now) <= activatedAt) {
      throw new Error('member share severed: previous handle space');
    }
  }
  if (!input.memberStore.activeForAuth(space.memberId)) {
    throw new Error('member share severed: owner member deleted or inactive');
  }
  if (space.memberId !== resolved.ownerMemberId) {
    throw new Error('member share severed: handle ownership mismatch');
  }
  if (resolved.ownerMemberId !== caller) {
    throw new Error('member share token not owned by caller');
  }
  const bucketRes = resolveMemberBucket(input.storageConfig, visibility, {
    isolatedTestAccount: space.bucketIsolation === 'test-isolated',
  });
  const scopedConfig: StorageConfig = {
    ...input.storageConfig,
    ...(visibility === 'public' ? { publicBucket: bucketRes.bucket } : { bucket: bucketRes.bucket }),
  };
  const store = createObjectStore(scopedConfig, input.storeDeps);
  const result = readMemberShareObject({
    ledger: input.ledger,
    store,
    token: input.token,
    authenticatedMemberId: caller,
    now: input.now,
    localPath: input.localPath,
  });
  return {
    ...result,
    bucket: bucketRes.bucket,
    isolatedBucket: bucketRes.isolated,
  };
}
