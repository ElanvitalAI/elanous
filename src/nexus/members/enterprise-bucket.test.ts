// ENT-BUCKET (0.4.12 P0 · accelerator · ENTERPRISE-SPACE.md):
// Verifies enterprise shared bucket HTTP API, atomic quota enforcement (한도 초과 거절),
// cross-org isolation (다른 기업 403), append-only metering ledger (미터 원장 1행),
// R1 read-only grace mode, R3 offboarding preservation, and fail-closed key validation.

import { Database } from 'bun:sqlite';
import { migrateOrgLedger } from './org-ledger.js';
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createMemberStore } from './member-store.js';
import { createEnterpriseBucketApi, createEnterpriseBucketRoute, validateBucketKey } from './enterprise-bucket.js';

const FIXED_NOW = new Date(1_800_000_000_000);
const FIXED_ISO = FIXED_NOW.toISOString();

const cleanups: Array<() => void> = [];

afterEach(() => {
  while (cleanups.length > 0) {
    try { cleanups.pop()!(); } catch { /* ignore cleanup errors */ }
  }
});

// The bucket API must accept a shared ledger database and keep using durable org IDs.
type BucketApi = ReturnType<typeof createEnterpriseBucketApi>;

function createWorld() {
  const dir = mkdtempSync(join(tmpdir(), 'ent-bucket-'));
  const memberStore = createMemberStore({ path: join(dir, 'members.sqlite') });
  const dbPath = join(dir, 'enterprise-bucket.sqlite');
  const api = createEnterpriseBucketApi({
    dbPath,
    memberStore,
    now: () => FIXED_NOW,
  });

  const makeMember = (name: string) => {
    const profile = memberStore.register(
      { sub: `sub-${name}`, email: `${name}@example.test`, emailVerified: true, name },
      { consents: { privacy: 'v1', terms: 'v1' } },
    );
    const session = memberStore.createSession(profile.id, FIXED_ISO);
    return { profile, token: session.token };
  };

  const alice = makeMember('alice');
  const bob = makeMember('bob');
  const carol = makeMember('carol');

  api.setOrgQuota('org-alpha', { maxBytes: 100, maxFiles: 2, maxFileBytes: 60 });
  api.setOrgQuota('org-beta', { maxBytes: 100, maxFiles: 2, maxFileBytes: 60 });
  api.setOrgMembership({ orgId: 'org-alpha', memberId: alice.profile.id, role: 'org-admin', status: 'active' });
  api.setOrgMembership({ orgId: 'org-alpha', memberId: bob.profile.id, role: 'member', status: 'active' });
  api.setOrgMembership({ orgId: 'org-beta', memberId: carol.profile.id, role: 'org-admin', status: 'active' });

  const callBucket = (bucket: BucketApi) => (
    token: string | null,
    method: string,
    path: string,
    body?: string,
    headers: Record<string, string> = {},
  ) =>
    bucket.handle(new Request(`https://bucket.example.test${path}`, {
      method,
      headers: {
        ...(token ? { cookie: `__Host-elanous_member_session=${token}` } : {}),
        ...headers,
      },
      ...(body === undefined ? {} : { body }),
    })) as Promise<Response>;

  cleanups.push(() => {
    api.close();
    memberStore.close();
    rmSync(dir, { recursive: true, force: true });
  });

  return { dir, dbPath, memberStore, api, alice, bob, carol, call: callBucket(api), callBucket };
}

describe('ENT-BUCKET (0.4.12 P0): enterprise shared bucket API, quota & metering ledger', () => {
  test('ENT-LEDGER-UNIFY-4 preserves bucket organization association across shared ledger migration', async () => {
    const w = createWorld();
    const key = '/v1/orgs/org-alpha/bucket/files/note.txt';
    const payload = 'before migration';
    expect((await w.call(w.alice.token, 'PUT', key, payload)).status).toBe(201);

    // Legacy bucket-only schemas are covered by enterprise-ledger.e2e.test.ts; here the ledger
    // gains org rows (with slugs) after bucket grants were written, then a new opener reads them.
    const db = new Database(w.dbPath);
    cleanups.push(() => db.close());
    if (db.query("SELECT 1 FROM sqlite_schema WHERE name = 'org_bucket_memberships'").get()) {
      db.exec('ALTER TABLE org_bucket_memberships RENAME TO org_memberships');
    }
    db.exec('PRAGMA foreign_keys = ON; CREATE TABLE members (id TEXT PRIMARY KEY)');
    db.query('INSERT INTO members (id) VALUES (?), (?)').run(w.alice.profile.id, w.carol.profile.id);
    migrateOrgLedger(db);
    const insertOrg = db.query(`
      INSERT INTO orgs (id, slug, display_name, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)
    `);
    insertOrg.run('org-alpha', 'alpha', 'Alpha', w.alice.profile.id, FIXED_ISO, FIXED_ISO);
    insertOrg.run('org-beta', 'beta', 'Beta', w.carol.profile.id, FIXED_ISO, FIXED_ISO);
    db.query(`
      INSERT INTO org_memberships (org_id, member_id, role, joined_at) VALUES (?, ?, 'org-admin', ?)
      ON CONFLICT(org_id, member_id) DO NOTHING
    `).run('org-alpha', w.alice.profile.id, FIXED_ISO);
    migrateOrgLedger(db);

    const shared = createEnterpriseBucketApi({ dbPath: w.dbPath, memberStore: w.memberStore, now: () => FIXED_NOW });
    cleanups.push(() => shared.close());
    const call = w.callBucket(shared);
    const list = await call(w.alice.token, 'GET', '/v1/orgs/alpha/bucket/files');
    expect(list.status).toBe(200);
    expect(await list.json()).toMatchObject({
      orgId: 'org-alpha', quota: { maxBytes: 100 }, files: [{ orgId: 'org-alpha', key: 'note.txt' }],
    });
    const get = await call(w.alice.token, 'GET', key);
    expect(get.status).toBe(200);
    expect(get.headers.get('x-elanous-org-id')).toBe('org-alpha');
    expect(await get.text()).toBe(payload);
    // Standalone bucket grants fold into the shared ledger (ENT-LEDGER-UNIFY-8); a ledger removal wins.
    expect((await call(w.carol.token, 'GET', '/v1/orgs/org-beta/bucket/files')).status).toBe(200);
    db.query('UPDATE org_memberships SET left_at = ? WHERE org_id = ? AND member_id = ?')
      .run(FIXED_ISO, 'org-beta', w.carol.profile.id);
    expect((await call(w.carol.token, 'GET', '/v1/orgs/org-beta/bucket/files')).status).toBe(403);
    expect((await call(w.alice.token, 'DELETE', key)).status).toBe(200);
    expect(shared.listMeterEntries('org-alpha').map(({ orgId, op }) => [orgId, op])).toEqual([
      ['org-alpha', 'put'], ['org-alpha', 'get'], ['org-alpha', 'delete'],
    ]);
    expect(shared.listMeterEntries('org-beta')).toEqual([]);
  });

  test('upload, list, download, overwrite, and delete record exact append-only meter ledger rows', async () => {
    const w = createWorld();
    const payload = 'hello-enterprise-bucket';
    const putRes = await w.call(
      w.alice.token,
      'PUT',
      '/v1/orgs/org-alpha/bucket/files/docs/guide.txt',
      payload,
      { 'content-type': 'text/plain' },
    );
    expect(putRes.status).toBe(201);
    const putBody = await putRes.json() as { file: { key: string; sizeBytes: number }; usedBytes: number; meterId: string };
    expect(putBody.file.key).toBe('docs/guide.txt');
    expect(putBody.file.sizeBytes).toBe(payload.length);
    expect(putBody.usedBytes).toBe(payload.length);
    expect(putBody.meterId.length).toBe(36);

    // Colleague in same org can list & download byte-identically, recording a get egress meter row.
    const listRes = await w.call(w.bob.token, 'GET', '/v1/orgs/org-alpha/bucket/files?prefix=docs/');
    expect(listRes.status).toBe(200);
    const listBody = await listRes.json() as { files: Array<{ key: string }>; usedFiles: number };
    expect(listBody.usedFiles).toBe(1);
    expect(listBody.files.map((f) => f.key)).toEqual(['docs/guide.txt']);

    const getRes = await w.call(w.bob.token, 'GET', '/v1/orgs/org-alpha/bucket/files/docs/guide.txt');
    expect(getRes.status).toBe(200);
    expect(await getRes.text()).toBe(payload);
    expect(getRes.headers.get('x-elanous-org-id')).toBe('org-alpha');

    // Non-uploader regular member cannot delete another colleague's file, but org-admin can.
    const bobDel = await w.call(w.bob.token, 'DELETE', '/v1/orgs/org-alpha/bucket/files/docs/guide.txt');
    expect(bobDel.status).toBe(403);
    const aliceDel = await w.call(w.alice.token, 'DELETE', '/v1/orgs/org-alpha/bucket/files/docs/guide.txt');
    expect(aliceDel.status).toBe(200);

    // Metering ledger has exact 3 append-only rows (put -> get -> delete).
    const meterRes = await w.call(w.alice.token, 'GET', '/v1/orgs/org-alpha/bucket/meter');
    expect(meterRes.status).toBe(200);
    const meterBody = await meterRes.json() as {
      usedBytes: number;
      usedFiles: number;
      totalEgressBytes: number;
      entries: Array<{ op: string; bytesDelta: number; egressBytes: number; storageBytesAfter: number }>;
    };
    expect(meterBody.usedBytes).toBe(0);
    expect(meterBody.usedFiles).toBe(0);
    expect(meterBody.totalEgressBytes).toBe(payload.length);
    expect(meterBody.entries.map((e) => ({
      op: e.op,
      bytesDelta: e.bytesDelta,
      egressBytes: e.egressBytes,
      storageBytesAfter: e.storageBytesAfter,
    }))).toEqual([
      { op: 'put', bytesDelta: payload.length, egressBytes: 0, storageBytesAfter: payload.length },
      { op: 'get', bytesDelta: 0, egressBytes: payload.length, storageBytesAfter: payload.length },
      { op: 'delete', bytesDelta: -payload.length, egressBytes: 0, storageBytesAfter: 0 },
    ]);
  });

  test('enforces single-file byte limit, total org byte quota, and max file count fail-closed', async () => {
    const w = createWorld();

    // 1. Single-file cap exceeded (61 > 60) -> 413
    const tooLarge = await w.call(w.alice.token, 'PUT', '/v1/orgs/org-alpha/bucket/files/big.bin', 'x'.repeat(61));
    expect(tooLarge.status).toBe(413);
    expect(await tooLarge.json()).toMatchObject({ error: 'bucket-quota-exceeded', reason: 'max-file-bytes' });

    // 2. Upload 60 bytes succeeds -> usedBytes=60, usedFiles=1
    const first = await w.call(w.alice.token, 'PUT', '/v1/orgs/org-alpha/bucket/files/a.bin', 'a'.repeat(60));
    expect(first.status).toBe(201);

    // 3. Second file of 50 bytes exceeds org maxBytes (60 + 50 > 100) -> 403
    const overBytes = await w.call(w.alice.token, 'PUT', '/v1/orgs/org-alpha/bucket/files/b.bin', 'b'.repeat(50));
    expect(overBytes.status).toBe(403);
    expect(await overBytes.json()).toMatchObject({ error: 'bucket-quota-exceeded', reason: 'max-bytes', usedBytes: 60, maxBytes: 100 });

    // 4. Upload 30 bytes succeeds -> usedBytes=90, usedFiles=2 (at maxFiles=2)
    const second = await w.call(w.alice.token, 'PUT', '/v1/orgs/org-alpha/bucket/files/b.bin', 'b'.repeat(30));
    expect(second.status).toBe(201);

    // 5. Third distinct file exceeds maxFiles (3 > 2) even though 5 bytes fits remaining bytes -> 403
    const overFiles = await w.call(w.alice.token, 'PUT', '/v1/orgs/org-alpha/bucket/files/c.bin', 'ccccc');
    expect(overFiles.status).toBe(403);
    expect(await overFiles.json()).toMatchObject({ error: 'bucket-quota-exceeded', reason: 'max-files', usedFiles: 2, maxFiles: 2 });

    // 6. Rejected writes created 0 extra meter rows; raising quota immediately allows upload.
    expect(w.api.listMeterEntries('org-alpha')).toHaveLength(2);
    w.api.setOrgQuota('org-alpha', { maxBytes: 200, maxFiles: 3, maxFileBytes: 100 });
    const third = await w.call(w.alice.token, 'PUT', '/v1/orgs/org-alpha/bucket/files/c.bin', 'ccccc');
    expect(third.status).toBe(201);
    expect(w.api.listMeterEntries('org-alpha')).toHaveLength(3);
  });

  test('isolates tenants with 403 cross-org denial, 401 unauthenticated, R1 grace read-only, and R3 offboarding preservation', async () => {
    const w = createWorld();
    const putRes = await w.call(w.bob.token, 'PUT', '/v1/orgs/org-alpha/bucket/files/shared/spec.md', '# Org Spec');
    expect(putRes.status).toBe(201);

    // Unauthenticated -> 401
    expect((await w.call(null, 'GET', '/v1/orgs/org-alpha/bucket/files')).status).toBe(401);

    // Cross-org member (carol from org-beta) -> 403 across list, get, put, delete, meter
    for (const [method, path, body] of [
      ['GET', '/v1/orgs/org-alpha/bucket/files', undefined],
      ['GET', '/v1/orgs/org-alpha/bucket/files/shared/spec.md', undefined],
      ['PUT', '/v1/orgs/org-alpha/bucket/files/shared/pwn.md', 'nope'],
      ['DELETE', '/v1/orgs/org-alpha/bucket/files/shared/spec.md', undefined],
      ['GET', '/v1/orgs/org-alpha/bucket/meter', undefined],
    ] as const) {
      const res = await w.call(w.carol.token, method, path, body);
      expect(res.status).toBe(403);
      expect(await res.json()).toMatchObject({ error: 'org-forbidden', orgId: 'org-alpha' });
    }

    // R1 grace read-only: reads succeed, writes rejected with 403 org-grace-read-only
    w.api.setOrgMembership({ orgId: 'org-alpha', memberId: w.bob.profile.id, role: 'member', status: 'grace' });
    expect((await w.call(w.bob.token, 'GET', '/v1/orgs/org-alpha/bucket/files/shared/spec.md')).status).toBe(200);
    const graceWrite = await w.call(w.bob.token, 'PUT', '/v1/orgs/org-alpha/bucket/files/shared/new.md', 'blocked');
    expect(graceWrite.status).toBe(403);
    expect(await graceWrite.json()).toMatchObject({ error: 'org-grace-read-only' });

    // R3 offboarding: bob is revoked -> 403 org-membership-revoked, but bob's uploaded file stays accessible to alice
    w.api.setOrgMembership({ orgId: 'org-alpha', memberId: w.bob.profile.id, role: 'member', status: 'revoked' });
    const revokedRead = await w.call(w.bob.token, 'GET', '/v1/orgs/org-alpha/bucket/files/shared/spec.md');
    expect(revokedRead.status).toBe(403);
    expect(await revokedRead.json()).toMatchObject({ error: 'org-membership-revoked' });

    const aliceStillReads = await w.call(w.alice.token, 'GET', '/v1/orgs/org-alpha/bucket/files/shared/spec.md');
    expect(aliceStillReads.status).toBe(200);
    expect(await aliceStillReads.text()).toBe('# Org Spec');
  });

  test('rejects traversal/invalid bucket keys and lazy route wrapper ignores unrelated paths', async () => {
    expect(validateBucketKey('docs/report.pdf')).toBe('docs/report.pdf');
    expect(validateBucketKey('../escape.txt')).toBeNull();
    expect(validateBucketKey('docs/../../escape.txt')).toBeNull();
    expect(validateBucketKey('/leading.txt')).toBeNull();
    expect(validateBucketKey('bad\\slash.txt')).toBeNull();

    const w = createWorld();
    const badKey = await w.call(w.alice.token, 'PUT', '/v1/orgs/org-alpha/bucket/files/docs%2F..%2Fescape.txt', 'x');
    expect(badKey.status).toBe(400);
    expect(await badKey.json()).toEqual({ error: 'invalid-bucket-key' });

    const route = createEnterpriseBucketRoute({
      memberStore: w.memberStore,
      dbPath: join(w.dir, 'lazy.sqlite'),
      now: () => FIXED_NOW,
    });
    cleanups.push(() => route.close());
    expect(route.handle(new Request('https://bucket.example.test/v1/health'))).toBeUndefined();
  });
});
