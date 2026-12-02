// MEMBER-FILE-SPACE-OWNERSHIP (0.4.17 · P1):
// Verifies idempotent file-space provisioning on handle confirmation, GCS/local
// `members/<handle>/{private,public}` layout, isolated test-account buckets,
// cross-member access denial, and immediate severance on handle change or deletion.

import { afterEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createMemberStore } from './member-store.js';
import {
  assertMemberFileSpaceOwnerAccess,
  listMemberFilesInSpace,
  readMemberFileInSpace,
  readMemberShareObjectInSpace,
  writeMemberFileInSpace,
} from './member-file-space.js';
import {
  memberObjectKey,
  resolveMemberBucket,
  type StorageConfig,
} from '../../storage/object-store.js';
import { createMemberShareLink, type MemberShareLedger } from '../../storage/member-share-link.js';

const temps: string[] = [];
function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  temps.push(dir);
  return dir;
}

function createMemoryShareLedger(): MemberShareLedger {
  let state: Record<string, unknown> | null = null;
  return {
    load: () => (state ? structuredClone(state) : null),
    update(mutate) {
      const { newState, result } = mutate(state ? structuredClone(state) : null);
      state = structuredClone(newState);
      return result;
    },
  };
}

afterEach(() => {
  while (temps.length > 0) {
    rmSync(temps.pop()!, { recursive: true, force: true });
  }
});

describe('MEMBER-FILE-SPACE-OWNERSHIP — idempotent space record & key layout', () => {
  test('handle confirmation provisions members/<handle>/{private,public} idempotently', () => {
    const dir = makeTempDir('mfs-idempotent-');
    const store = createMemberStore({ path: join(dir, 'members.db') });
    try {
      const reg = store.register(
        { sub: 'sub-alice', email: 'alice@example.com', emailVerified: true, name: 'Alice' },
        { consents: { privacy: 'rev-1', terms: 'rev-1' } },
      );
      expect(store.fileSpaceForMember(reg.id)).toBeNull();

      const h1 = store.claimHandle(reg.id, 'alice_dev');
      expect(h1).toBe('alice_dev');
      const space1 = store.fileSpaceForMember(reg.id)!;
      expect(space1).toMatchObject({
        memberId: reg.id,
        handle: 'alice_dev',
        privatePrefix: 'members/alice_dev/private',
        publicPrefix: 'members/alice_dev/public',
        bucketIsolation: 'standard',
        status: 'active',
        revokedReason: null,
      });

      // Re-claiming the same handle and calling ensureFileSpaceForMember are idempotent
      expect(store.claimHandle(reg.id, 'alice_dev')).toBe('alice_dev');
      const space2 = store.ensureFileSpaceForMember(reg.id);
      expect(space2.handle).toBe('alice_dev');
      expect(space2.createdAt).toBe(space1.createdAt);
      expect(space2.status).toBe('active');
    } finally {
      store.close();
    }
  });

  test('memberObjectKey enforces members/<handle>/{private,public}/<rel> and rejects traversal/encoding', () => {
    expect(memberObjectKey('alice_dev', 'private', 'docs/report.pdf')).toBe('members/alice_dev/private/docs/report.pdf');
    expect(memberObjectKey('alice_dev', 'public', 'avatar.png')).toBe('members/alice_dev/public/avatar.png');
    expect(() => memberObjectKey('alice_dev', 'private', '../bob/private/a.txt')).toThrow();
    expect(() => memberObjectKey('alice_dev', 'private', 'a%2fb.txt')).toThrow();
    expect(() => memberObjectKey('alice_dev', 'private', 'members/alice_dev/private/a.txt')).toThrow();
    expect(() => memberObjectKey('em_bad', 'private', 'a.txt')).toThrow();
  });
});

describe('MEMBER-FILE-SPACE-OWNERSHIP — isolated test bucket & cross-member denial', () => {
  test('isolated test account writes only into isolated bucket and blocks cross-member access', () => {
    const dir = makeTempDir('mfs-iso-');
    const store = createMemberStore({ path: join(dir, 'members.db') });
    const storageConfig: StorageConfig = {
      provider: 'local',
      localDir: join(dir, 'storage'),
      bucket: 'prod-private',
      publicBucket: 'prod-public',
      testBucket: 'iso-test-private',
      testPublicBucket: 'iso-test-public',
      prefix: 'monad',
    };
    try {
      const alice = store.register(
        { sub: 'sub-alice-iso', email: 'alice-test@example.com', emailVerified: true, name: 'Alice Test' },
        { consents: { privacy: 'rev-1', terms: 'rev-1' } },
      );
      const bob = store.register(
        { sub: 'sub-bob-iso', email: 'bob-test@example.com', emailVerified: true, name: 'Bob Test' },
        { consents: { privacy: 'rev-1', terms: 'rev-1' } },
      );
      store.claimHandle(alice.id, 'alicetest');
      store.claimHandle(bob.id, 'bobtest');
      const isoSpace = store.ensureFileSpaceForMember(alice.id, { bucketIsolation: 'test-isolated' });
      expect(isoSpace.bucketIsolation).toBe('test-isolated');

      // Owner writes into isolated test bucket
      const receipt = writeMemberFileInSpace({
        memberStore: store,
        storageConfig,
        authenticatedMemberId: alice.id,
        handle: 'alicetest',
        visibility: 'private',
        relPath: 'notes/secret.txt',
        body: 'alice-private-bytes',
      });
      expect(receipt.isolatedBucket).toBe(true);
      expect(receipt.bucket).toBe('iso-test-private');
      expect(receipt.objectKey).toBe('members/alicetest/private/notes/secret.txt');
      expect(existsSync(join(dir, 'storage', 'iso-test-private', 'members/alicetest/private/notes/secret.txt'))).toBe(true);
      expect(existsSync(join(dir, 'storage', 'prod-private', 'members/alicetest/private/notes/secret.txt'))).toBe(false);

      // Owner reads back cleanly
      const outPath = join(dir, 'out.txt');
      readMemberFileInSpace({
        memberStore: store,
        storageConfig,
        authenticatedMemberId: alice.id,
        handle: 'alicetest',
        visibility: 'private',
        relPath: 'notes/secret.txt',
        localPath: outPath,
      });
      expect(readFileSync(outPath, 'utf8')).toBe('alice-private-bytes');

      const listed = listMemberFilesInSpace({
        memberStore: store,
        storageConfig,
        authenticatedMemberId: alice.id,
        handle: 'alicetest',
        visibility: 'private',
      });
      expect(listed.isolatedBucket).toBe(true);
      expect(listed.keys).toEqual(['members/alicetest/private/notes/secret.txt']);

      // Cross-member access denied (private read, write, list, and unauthenticated)
      expect(() =>
        assertMemberFileSpaceOwnerAccess({
          memberStore: store,
          storageConfig,
          authenticatedMemberId: bob.id,
          handle: 'alicetest',
          visibility: 'private',
          relPath: 'notes/secret.txt',
        }),
      ).toThrow(/cross-member access forbidden/);
      expect(() =>
        writeMemberFileInSpace({
          memberStore: store,
          storageConfig,
          authenticatedMemberId: bob.id,
          handle: 'alicetest',
          visibility: 'public',
          relPath: 'pwn.txt',
          body: 'bad',
        }),
      ).toThrow(/cross-member access forbidden/);
      expect(() =>
        assertMemberFileSpaceOwnerAccess({
          memberStore: store,
          storageConfig,
          authenticatedMemberId: '',
          handle: 'alicetest',
          visibility: 'private',
          relPath: 'notes/secret.txt',
        }),
      ).toThrow(/unauthenticated/);
    } finally {
      store.close();
    }
  });

  test('GCS isolated test bucket resolution fails closed when missing or colliding with prod bucket', () => {
    const gcsMissingTest: StorageConfig = {
      provider: 'gcs',
      localDir: '/tmp/unused',
      bucket: 'elanous-prod-members',
      publicBucket: 'elanous-prod-members-pub',
      prefix: 'monad',
    };
    expect(() => resolveMemberBucket(gcsMissingTest, 'private', { isolatedTestAccount: true }))
      .toThrow(/isolated test bucket required/);

    const gcsColliding: StorageConfig = {
      ...gcsMissingTest,
      testBucket: 'elanous-prod-members',
    };
    expect(() => resolveMemberBucket(gcsColliding, 'private', { isolatedTestAccount: true }))
      .toThrow(/must be distinct from production bucket/);

    const gcsDistinct: StorageConfig = {
      ...gcsMissingTest,
      testBucket: 'elanous-test-members-iso',
      testPublicBucket: 'elanous-test-members-iso-pub',
    };
    expect(resolveMemberBucket(gcsDistinct, 'private', { isolatedTestAccount: true })).toEqual({
      kind: 'private',
      bucket: 'elanous-test-members-iso',
      isolated: true,
    });
  });
});

describe('MEMBER-FILE-SPACE-OWNERSHIP — handle change & deletion sever spaces and share links', () => {
  test('legacy handle migration revokes old handle space and severs old share link immediately', () => {
    const dir = makeTempDir('mfs-rename-');
    const store = createMemberStore({ path: join(dir, 'members.db') });
    const ledger = createMemoryShareLedger();
    const storageConfig: StorageConfig = {
      provider: 'local',
      localDir: join(dir, 'storage'),
      bucket: 'members-priv',
      publicBucket: 'members-pub',
      prefix: 'monad',
    };
    const now = Date.parse('2026-12-01T00:00:00.000Z');
    try {
      const reg = store.register(
        { sub: 'sub-rename', email: 'rename@example.com', emailVerified: true, name: 'Rename' },
        { consents: { privacy: 'rev-1', terms: 'rev-1' } },
      );
      // Legacy underscore handle -> later migrates to clean public label
      store.claimHandle(reg.id, 'old_name');
      const receipt = writeMemberFileInSpace({
        memberStore: store,
        storageConfig,
        authenticatedMemberId: reg.id,
        handle: 'old_name',
        visibility: 'private',
        relPath: 'doc.txt',
        body: 'hello-v1',
      });
      const share = createMemberShareLink(ledger, receipt.objectKey, {
        ownerMemberId: reg.id,
        generation: receipt.generation!,
        now,
      });

      // Share works while handle space is active
      const okPath = join(dir, 'before.txt');
      readMemberShareObjectInSpace({
        memberStore: store,
        storageConfig,
        ledger,
        token: share.token,
        authenticatedMemberId: reg.id,
        now: now + 1000,
        localPath: okPath,
      });
      expect(readFileSync(okPath, 'utf8')).toBe('hello-v1');

      // Migrate handle: old space revoked with handle-changed, new space provisioned active
      store.claimHandle(reg.id, 'newname');
      expect(store.fileSpaceForHandle('old_name')).toMatchObject({
        status: 'revoked',
        revokedReason: 'handle-changed',
      });
      expect(store.fileSpaceForMember(reg.id)).toMatchObject({
        handle: 'newname',
        status: 'active',
      });

      // Old share link is immediately severed even though token has not expired
      expect(() =>
        readMemberShareObjectInSpace({
          memberStore: store,
          storageConfig,
          ledger,
          token: share.token,
          authenticatedMemberId: reg.id,
          now: now + 2000,
          localPath: join(dir, 'after.txt'),
        }),
      ).toThrow(/severed.*handle-changed/);
    } finally {
      store.close();
    }
  });

  test('member account deletion revokes file space and severs share links immediately', () => {
    const dir = makeTempDir('mfs-delete-');
    const store = createMemberStore({ path: join(dir, 'members.db') });
    const ledger = createMemoryShareLedger();
    const storageConfig: StorageConfig = {
      provider: 'local',
      localDir: join(dir, 'storage'),
      bucket: 'members-priv',
      publicBucket: 'members-pub',
      prefix: 'monad',
    };
    const now = Date.parse('2026-12-01T00:00:00.000Z');
    try {
      const reg = store.register(
        { sub: 'sub-del', email: 'del@example.com', emailVerified: true, name: 'Delete Me' },
        { consents: { privacy: 'rev-1', terms: 'rev-1' } },
      );
      store.claimHandle(reg.id, 'deluser');
      const receipt = writeMemberFileInSpace({
        memberStore: store,
        storageConfig,
        authenticatedMemberId: reg.id,
        handle: 'deluser',
        visibility: 'private',
        relPath: 'vault.txt',
        body: 'secret',
      });
      const share = createMemberShareLink(ledger, receipt.objectKey, {
        ownerMemberId: reg.id,
        generation: receipt.generation!,
        now,
      });

      expect(store.requestDeletion(reg.session.token)).toBe(true);
      expect(store.fileSpaceForMember(reg.id)).toBeNull();
      expect(store.fileSpaceForHandle('deluser')).toMatchObject({
        status: 'revoked',
        revokedReason: 'member-deleted',
      });

      expect(() =>
        assertMemberFileSpaceOwnerAccess({
          memberStore: store,
          storageConfig,
          authenticatedMemberId: reg.id,
          handle: 'deluser',
          visibility: 'private',
          relPath: 'vault.txt',
        }),
      ).toThrow(/inactive or deleted/);

      expect(() =>
        readMemberShareObjectInSpace({
          memberStore: store,
          storageConfig,
          ledger,
          token: share.token,
          authenticatedMemberId: reg.id,
          now: now + 1000,
          localPath: join(dir, 'after-del.txt'),
        }),
      ).toThrow(/severed/);
    } finally {
      store.close();
    }
  });
});
