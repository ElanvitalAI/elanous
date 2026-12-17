import { afterEach, expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createMemberStore } from './member-store.js';

const stores: ReturnType<typeof createMemberStore>[] = [];
afterEach(() => { for (const store of stores.splice(0)) store.close(); });

test('member plan is read from the catalog and free includes relay access', () => {
  const store = createMemberStore({ path: ':memory:' });
  stores.push(store);
  const member = store.register({ sub: 'google-sub', email: 'member@example.test', emailVerified: true, name: 'Member' }, {
    consents: { privacy: 'rev-1', terms: 'rev-1' },
  });
  expect(store.memberPlanForMember(member.id)).toEqual({ plan: 'free', entitlements: { 'relay.connect': true,
    'backup.sync': true, 'backup.maxSyncBytes': 268435456, 'backup.maxGenerations': 64,
    'backup.dataKinds': ['sessions', 'memory', 'settings'] } });

  store.provisionPlan({ plan: 'catalog-row', entitlements: { feature: true } });
  expect(store.assignPlan(member.id, 'catalog-row')).toBe(true);
  expect(store.memberPlanForMember(member.id)).toEqual({ plan: 'catalog-row', entitlements: { feature: true } });
});

test('event-code provisioning keeps the current default window unless dates are supplied', () => {
  const store = createMemberStore({ path: ':memory:' });
  stores.push(store);

  store.provisionEventCode({ code: 'DEFAULT-WINDOW', maxUses: Number.MAX_SAFE_INTEGER });
  expect(store.validateCode('DEFAULT-WINDOW', 'event', '2026-11-13T14:59:59.999Z'))
    .toEqual({ valid: false, reason: 'inactive' });
  expect(store.validateCode('DEFAULT-WINDOW', 'event', '2026-11-13T15:00:00.000Z').valid).toBe(true);
  expect(store.validateCode('DEFAULT-WINDOW', 'event', '2026-11-15T15:00:00.000Z'))
    .toEqual({ valid: false, reason: 'inactive' });

  store.provisionEventCode({
    code: 'EXTENDED-WINDOW',
    maxUses: Number.MAX_SAFE_INTEGER,
    startsAt: '2026-11-20T00:00:00.000Z',
    endsAt: '2026-11-30T15:00:00.000Z',
  });
  expect(store.validateCode('EXTENDED-WINDOW', 'event', '2026-11-19T23:59:59.999Z'))
    .toEqual({ valid: false, reason: 'inactive' });
  expect(store.validateCode('EXTENDED-WINDOW', 'event', '2026-11-20T00:00:00.000Z').valid).toBe(true);
  expect(store.validateCode('EXTENDED-WINDOW', 'event', '2026-11-30T15:00:00.000Z'))
    .toEqual({ valid: false, reason: 'inactive' });

  store.provisionEventCode({
    code: 'START-ONLY',
    maxUses: Number.MAX_SAFE_INTEGER,
    startsAt: '2026-11-10T00:00:00.000Z',
  });
  expect(store.validateCode('START-ONLY', 'event', '2026-11-12T00:00:00.000Z').valid).toBe(true);

  store.provisionEventCode({
    code: 'END-ONLY',
    maxUses: Number.MAX_SAFE_INTEGER,
    endsAt: '2026-11-20T00:00:00.000Z',
  });
  expect(store.validateCode('END-ONLY', 'event', '2026-11-18T00:00:00.000Z').valid).toBe(true);

  store.provisionEventCode({
    code: 'OFFSET-WINDOW',
    maxUses: Number.MAX_SAFE_INTEGER,
    startsAt: '2026-11-20T09:00:00+09:00',
    endsAt: '2026-12-01T00:00:00.000Z',
  });
  expect(store.validateCode('OFFSET-WINDOW', 'event', '2026-11-20T00:00:00.000Z').valid).toBe(true);

  store.provisionEventCode({
    code: 'MINUTE-PRECISION-WINDOW',
    maxUses: Number.MAX_SAFE_INTEGER,
    startsAt: '2026-11-20T00:00Z',
    endsAt: '2026-12-01T00:00Z',
  });
  expect(store.validateCode('MINUTE-PRECISION-WINDOW', 'event', '2026-11-20T00:00:00.000Z').valid).toBe(true);
});

test('event-code provisioning rejects malformed or empty windows', () => {
  const store = createMemberStore({ path: ':memory:' });
  stores.push(store);

  expect(() => store.provisionEventCode({ code: 'BAD-DATE', maxUses: Number.MAX_SAFE_INTEGER, startsAt: 'not-a-date' }))
    .toThrow('invalid event code configuration');
  expect(() => store.provisionEventCode({
    code: 'INVALID-CALENDAR-DATE',
    maxUses: Number.MAX_SAFE_INTEGER,
    startsAt: '2026-02-30T00:00:00.000Z',
  })).toThrow('invalid event code configuration');
  expect(() => store.provisionEventCode({
    code: 'REVERSED-WINDOW',
    maxUses: Number.MAX_SAFE_INTEGER,
    startsAt: '2026-11-30T15:00:00.000Z',
    endsAt: '2026-11-20T00:00:00.000Z',
  })).toThrow('invalid event code configuration');
});

test('explicitly revoked free relay entitlement survives store reopening', () => {
  const dir = mkdtempSync(join(tmpdir(), 'member-free-plan-'));
  const path = join(dir, 'members.sqlite');
  let store = createMemberStore({ path });
  try {
    const member = store.register({ sub: 'free-sub', email: 'free@example.test', emailVerified: true, name: 'Free' },
      { consents: { privacy: 'v1', terms: 'v1' } });
    store.provisionPlan({ plan: 'free', entitlements: { 'relay.connect': false } });
    store.close();
    store = createMemberStore({ path });
    expect(store.memberPlanForMember(member.id)?.entitlements['relay.connect']).toBe(false);
  } finally { store.close(); rmSync(dir, { recursive: true, force: true }); }
});

test('explicit backup.sync removal and edited limits survive store reopening (defaults are one-shot)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'member-backup-defaults-'));
  const path = join(dir, 'members.sqlite');
  let store = createMemberStore({ path });
  try {
    const member = store.register({ sub: 'backup-sub', email: 'backup@example.test', emailVerified: true, name: 'Backup' },
      { consents: { privacy: 'v1', terms: 'v1' } });
    // Explicit operator edit: revoke sync and set a custom byte ceiling.
    store.provisionPlan({ plan: 'free', entitlements: { 'relay.connect': true, 'backup.sync': false,
      'backup.maxSyncBytes': 1024, 'backup.maxGenerations': 3,
      'backup.dataKinds': ['sessions'] } });
    store.close();
    store = createMemberStore({ path });
    const entitlements = store.memberPlanForMember(member.id)?.entitlements;
    expect(entitlements?.['backup.sync']).toBe(false);
    expect(entitlements?.['backup.maxSyncBytes']).toBe(1024);
    expect(entitlements?.['backup.maxGenerations']).toBe(3);
    expect(entitlements?.['backup.dataKinds']).toEqual(['sessions']);
    // Reopening again must still not re-offer the defaults.
    store.close();
    store = createMemberStore({ path });
    expect(store.memberPlanForMember(member.id)?.entitlements?.['backup.sync']).toBe(false);
  } finally { store.close(); rmSync(dir, { recursive: true, force: true }); }
});

test('pre-marker partial backup entitlements stay untouched and keep failing closed (all-or-nothing fill)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'member-backup-prefill-'));
  const path = join(dir, 'members.sqlite');
  let store = createMemberStore({ path });
  try {
    const member = store.register({ sub: 'prefill-sub', email: 'prefill@example.test', emailVerified: true, name: 'Pre' },
      { consents: { privacy: 'v1', terms: 'v1' } });
    // Operator edit predating the first fill: a tuned byte ceiling with sync intentionally absent.
    store.provisionPlan({ plan: 'free', entitlements: { 'relay.connect': true, 'backup.maxSyncBytes': 2048 } });
    store.close();
    // A racing opener's marker insert never landed: the next open migrates again — and must
    // treat any backup.* key as explicit operator state: no default top-up, sync stays absent,
    // and the row keeps failing closed (quota-unavailable) at read time.
    const raw = new Database(path);
    try { raw.query(`DELETE FROM member_store_migration WHERE id='free-backup-defaults-v2'`).run(); }
    finally { raw.close(); }
    store = createMemberStore({ path });
    const entitlements = store.memberPlanForMember(member.id)?.entitlements;
    expect(entitlements?.['backup.maxSyncBytes']).toBe(2048);
    expect(entitlements?.['backup.sync']).toBeUndefined();
    expect(entitlements?.['backup.maxGenerations']).toBeUndefined();
    expect(entitlements?.['backup.dataKinds']).toBeUndefined();
  } finally { store.close(); rmSync(dir, { recursive: true, force: true }); }
});

test('pre-marker clean free row without any backup key gains the full default set in one shot', () => {
  const dir = mkdtempSync(join(tmpdir(), 'member-backup-clean-'));
  const path = join(dir, 'members.sqlite');
  let store = createMemberStore({ path });
  try {
    const member = store.register({ sub: 'clean-sub', email: 'clean@example.test', emailVerified: true, name: 'Clean' },
      { consents: { privacy: 'v1', terms: 'v1' } });
    // Simulate a pre-feature database: the free row carries no backup.* key and the marker is absent.
    store.close();
    const raw = new Database(path);
    try {
      raw.query(`UPDATE member_plan_catalog SET entitlements_json = '{"relay.connect":true}' WHERE plan = 'free'`).run();
      raw.query(`DELETE FROM member_store_migration WHERE id='free-backup-defaults-v2'`).run();
    } finally { raw.close(); }
    store = createMemberStore({ path });
    const entitlements = store.memberPlanForMember(member.id)?.entitlements;
    expect(entitlements?.['backup.sync']).toBe(true);
    expect(entitlements?.['backup.maxSyncBytes']).toBe(268435456);
    expect(entitlements?.['backup.maxGenerations']).toBe(64);
    expect(entitlements?.['backup.dataKinds']).toEqual(['sessions', 'memory', 'settings']);
  } finally { store.close(); rmSync(dir, { recursive: true, force: true }); }
});

test('v1-migrated database never re-offers defaults: an operator-emptied free row stays empty', () => {
  const dir = mkdtempSync(join(tmpdir(), 'member-backup-v1-marker-'));
  const path = join(dir, 'members.sqlite');
  let store = createMemberStore({ path });
  try {
    const member = store.register({ sub: 'v1-sub', email: 'v1@example.test', emailVerified: true, name: 'V1' },
      { consents: { privacy: 'v1', terms: 'v1' } });
    // A database that ran the v1 fill, after which the operator removed every backup.* key
    // (a deliberate full deprovision). The row looks clean again — v2 must not refill it.
    store.close();
    const raw = new Database(path);
    try {
      raw.query(`DELETE FROM member_store_migration WHERE id='free-backup-defaults-v2'`).run();
      raw.query(`INSERT OR REPLACE INTO member_store_migration (id) VALUES ('free-backup-defaults-v1')`).run();
      raw.query(`UPDATE member_plan_catalog SET entitlements_json = '{"relay.connect":true}' WHERE plan = 'free'`).run();
    } finally { raw.close(); }
    store = createMemberStore({ path });
    const entitlements = store.memberPlanForMember(member.id)?.entitlements;
    expect(entitlements?.['backup.sync']).toBeUndefined();
    expect(entitlements?.['backup.maxSyncBytes']).toBeUndefined();
    expect(entitlements?.['backup.maxGenerations']).toBeUndefined();
    expect(entitlements?.['backup.dataKinds']).toBeUndefined();
    // The v1 completion is respected forever: v2 never even writes its marker there.
    const check = new Database(path);
    try {
      const v2 = check.query(`SELECT COUNT(*) AS n FROM member_store_migration WHERE id='free-backup-defaults-v2'`).get() as { n: number };
      expect(v2.n).toBe(0);
    } finally { check.close(); }
  } finally { store.close(); rmSync(dir, { recursive: true, force: true }); }
});

test('concurrent openers stay crash-free: the loser skips the fill and a lost marker refills without clobbering edits', () => {
  const dir = mkdtempSync(join(tmpdir(), 'member-backup-atomic-'));
  const path = join(dir, 'members.sqlite');
  const first = createMemberStore({ path });
  const second = createMemberStore({ path });
  try {
    const member = first.register({ sub: 'atomic-sub', email: 'atomic@example.test', emailVerified: true, name: 'Atomic' },
      { consents: { privacy: 'v1', terms: 'v1' } });
    first.provisionPlan({ plan: 'free', entitlements: { 'relay.connect': true, 'backup.sync': true,
      'backup.maxSyncBytes': 4096, 'backup.maxGenerations': 2, 'backup.dataKinds': ['sessions'] } });
    // The second opener saw the marker and skipped the fill — it must stay readable and unharmed.
    expect(second.memberPlanForMember(member.id)?.entitlements?.['backup.maxSyncBytes']).toBe(4096);
    // The marker insert of a racing opener is lost: the next open wins the fill again.
    // INSERT OR IGNORE can never crash into the primary key; the all-or-nothing fill keeps the edits.
    const raw = new Database(path);
    try { raw.query(`DELETE FROM member_store_migration WHERE id='free-backup-defaults-v2'`).run(); }
    finally { raw.close(); }
    const third = createMemberStore({ path });
    try {
      const entitlements = third.memberPlanForMember(member.id)?.entitlements;
      expect(entitlements?.['backup.sync']).toBe(true);
      expect(entitlements?.['backup.maxSyncBytes']).toBe(4096);
      expect(entitlements?.['backup.maxGenerations']).toBe(2);
      expect(entitlements?.['backup.dataKinds']).toEqual(['sessions']);
      const check = new Database(path);
      try {
        const marker = check.query(`SELECT COUNT(*) AS n FROM member_store_migration WHERE id='free-backup-defaults-v2'`).get() as { n: number };
        expect(marker.n).toBe(1);
      } finally { check.close(); }
    } finally { third.close(); }
  } finally { first.close(); second.close(); rmSync(dir, { recursive: true, force: true }); }
});

test('signup issues one private member key and rotation invalidates the old key', () => {
  const dir = mkdtempSync(join(tmpdir(), 'member-key-store-'));
  const path = join(dir, 'members.sqlite');
  const store = createMemberStore({ path });
  try {
    const member = store.register({ sub: 'key-sub', email: 'key@example.test', emailVerified: true, name: 'Key Member' },
      { consents: { privacy: 'v1', terms: 'v1' } });
    const first = member.initialKey!;
    expect(first.key.startsWith('emk_')).toBe(true);
    expect(store.memberForGoogleSub('key-sub')).not.toHaveProperty('initialKey');
    expect(store.listMemberKeys(member.id)).toMatchObject([{ id: first.id, name: 'signup' }]);
    expect(store.isActiveMemberKeyId(member.id, first.id)).toBe(true);
    expect(store.isActiveMemberKeyId('other-owner', first.id)).toBe(false);
    expect(store.isActiveMemberKeyId(member.id, 'not-a-uuid')).toBe(false);
    expect(store.listMemberKeys(member.id)[0]?.lastUsedAt).toBeNull();
    expect(readFileSync(path).includes(first.key)).toBe(false);
    const rotated = store.rotateMemberKey(member.id, first.id);
    expect(store.isActiveMemberKeyId(member.id, first.id)).toBe(false);
    expect(store.isActiveMemberKeyId(member.id, rotated.id)).toBe(true);
    expect(store.listMemberKeys(member.id)).toMatchObject([{ id: rotated.id }]);
    expect(store.revokeMemberKey(member.id, rotated.id)).toBe(true);
    expect(store.isActiveMemberKeyId(member.id, rotated.id)).toBe(false);
    expect(store.listMemberKeys(member.id)).toEqual([]);
  } finally { store.close(); rmSync(dir, { recursive: true, force: true }); }
});

test('migrates existing app auth code tables to the PKCE challenge column', () => {
  const directory = mkdtempSync(join(tmpdir(), 'member-store-legacy-'));
  const path = join(directory, 'members.sqlite');
  const legacy = new Database(path);
  legacy.exec(`CREATE TABLE member_app_auth_codes (
    code_hash TEXT PRIMARY KEY, state_hash TEXT NOT NULL, member_id TEXT NOT NULL,
    app_id TEXT NOT NULL, expires_at TEXT NOT NULL, consumed_at TEXT
  )`);
  legacy.close();
  let store: ReturnType<typeof createMemberStore> | undefined;
  try {
    store = createMemberStore({ path });
    const migrated = new Database(path, { readonly: true });
    try {
      const columns = migrated.query('PRAGMA table_info(member_app_auth_codes)').all() as Array<{ name: string }>;
      expect(columns.some(column => column.name === 'code_challenge')).toBe(true);
    } finally { migrated.close(); }
  } finally { store?.close(); rmSync(directory, { recursive: true, force: true }); }
});

test('persisted deletion state gates synchronous auth effects after reopening', () => {
  const directory = mkdtempSync(join(tmpdir(), 'member-deletion-auth-'));
  const path = join(directory, 'members.sqlite');
  let store = createMemberStore({ path });
  try {
    const member = store.register({ sub: 'deleted-sub', email: 'deleted@example.test', emailVerified: true, name: 'Deleted' },
      { consents: { privacy: 'v1', terms: 'v1' } });
    let effects = 0;
    expect(store.withActiveForAuth(member.id, () => ++effects)).toEqual({ active: true, value: 1 });
    expect(store.requestDeletion(member.session.token)).toBe(true);
    store.close();
    store = createMemberStore({ path });
    expect(store.activeForAuth(member.id)).toBe(false);
    expect(store.withActiveForAuth(member.id, () => ++effects)).toEqual({ active: false });
    expect(effects).toBe(1);
    expect(() => store.createSession(member.id)).toThrow('member is not active for session');
    expect(() => store.register({ sub: 'deleted-sub', email: 'deleted@example.test', emailVerified: true, name: 'Deleted' },
      { consents: { privacy: 'v1', terms: 'v1' } })).toThrow('member is not active for registration');
    expect(store.ensureNativeAppSlotForMember(member.id)).toBeNull();
    const db = new Database(path);
    try {
      // Simulate a stale unrevoked row: persisted deletion must still deny its session.
      db.query('UPDATE member_sessions SET revoked_at = NULL WHERE member_id = ?').run(member.id);
      expect(store.memberForSession(member.session.token)).toBeNull();
      db.query("UPDATE member_deletion_requests SET status = 'completed' WHERE member_id = ?").run(member.id);
      expect(store.activeForAuth(member.id)).toBe(false);
      expect(store.memberForSession(member.session.token)).toBeNull();
      db.query("UPDATE member_deletion_requests SET status = 'cancelled' WHERE member_id = ?").run(member.id);
      expect(store.activeForAuth(member.id)).toBe(true);
      expect(store.memberForSession(member.session.token)?.id).toBe(member.id);
      expect(store.createSession(member.id).token).toBeTruthy();
    } finally { db.close(); }
    expect(store.activeForAuth('missing-member')).toBe(false);
  } finally { store.close(); rmSync(directory, { recursive: true, force: true }); }
});

test('deletion lookup failure is an error and cannot run an auth effect', () => {
  const directory = mkdtempSync(join(tmpdir(), 'member-deletion-lookup-'));
  const path = join(directory, 'members.sqlite');
  const store = createMemberStore({ path });
  try {
    const member = store.register({ sub: 'failure-sub', email: 'failure@example.test', emailVerified: true, name: 'Failure' },
      { consents: { privacy: 'v1', terms: 'v1' } });
    const db = new Database(path);
    try { db.exec('DROP TABLE member_deletion_requests'); } finally { db.close(); }
    let effects = 0;
    expect(() => store.activeForAuth(member.id)).toThrow();
    expect(() => store.withActiveForAuth(member.id, () => ++effects)).toThrow();
    expect(() => store.createSession(member.id)).toThrow();
    expect(() => store.memberForSession(member.session.token)).toThrow();
    expect(effects).toBe(0);
  } finally { store.close(); rmSync(directory, { recursive: true, force: true }); }
});

test('confirmed handles change only after 30 days and retire the previous name', () => {
  let clock = Date.parse('2026-01-01T00:00:00.000Z');
  const store = createMemberStore({ path: ':memory:', now: () => clock });
  stores.push(store);
  const member = store.register({ sub: 'handle-owner', email: 'owner@example.test', emailVerified: true, name: 'Owner' }, { consents: { privacy: 'v1', terms: 'v1' } });
  const other = store.register({ sub: 'handle-other', email: 'other@example.test', emailVerified: true, name: 'Other' }, { consents: { privacy: 'v1', terms: 'v1' } });
  expect(store.claimHandle(member.id, 'firsthandle')).toBe('firsthandle');
  expect(() => store.claimHandle(member.id, 'secondhandle')).toThrow('cannot be changed');
  expect(() => store.claimHandle(member.id, 'secondhandle')).toThrow('2026-01-31T00:00:00.000Z');
  clock = Date.parse('2026-01-31T00:00:00.000Z');
  expect(store.claimHandle(member.id, 'secondhandle')).toBe('secondhandle');
  expect(store.memberForPublicUserSlug('firsthandle')).toBeNull();
  expect(() => store.claimHandle(other.id, 'firsthandle')).toThrow('member ID already taken');
});

test('same-handle and failed requests do not extend the change cooldown', () => {
  let clock = Date.parse('2026-01-01T00:00:00Z');
  const store = createMemberStore({ path: ':memory:', now: () => clock });
  stores.push(store);
  const register = (name: string) => store.register({ sub: name, email: `${name}@example.test`, emailVerified: true, name }, { consents: { privacy: 'v1', terms: 'v1' } });
  const owner = register('clockowner');
  const other = register('clockother');
  store.claimHandle(owner.id, 'clockfirst');
  store.claimHandle(other.id, 'clocktaken');
  clock = Date.parse('2026-01-30T23:59:59.999Z');
  expect(store.claimHandle(owner.id, 'clockfirst')).toBe('clockfirst');
  expect(() => store.claimHandle(owner.id, 'clocknext')).toThrow('2026-01-31T00:00:00.000Z');
  clock = Date.parse('2026-01-31T00:00:00Z');
  expect(() => store.claimHandle(owner.id, 'clocktaken')).toThrow('member ID already taken');
  expect(store.claimHandle(owner.id, 'clocknext')).toBe('clocknext');
});

test('old handles remain reserved beyond multiple changes and can be reclaimed', () => {
  let clock = Date.parse('2026-01-01T00:00:00Z');
  const dir = mkdtempSync(join(tmpdir(), 'handle-history-'));
  const path = join(dir, 'members.sqlite');
  let store = createMemberStore({ path, now: () => clock });
  const register = (name: string) => store.register({ sub: name, email: `${name}@example.test`, emailVerified: true, name }, { consents: { privacy: 'v1', terms: 'v1' } });
  try {
    const owner = register('ownerhistory');
    const other = register('otherhistory');
    const names = ['historya', 'historyb', 'historyc', 'historyd', 'historye', 'historyf', 'historyg'];
    for (const name of names) {
      expect(store.claimHandle(owner.id, name)).toBe(name);
      clock += 30 * 24 * 60 * 60 * 1000;
    }
    expect(store.handleClaims()).toContainEqual({ handle: 'historyg', memberId: owner.id });
    const db = new Database(path);
    try { expect((db.query("SELECT status FROM member_file_spaces WHERE handle = 'historya'").get() as { status: string }).status).toBe('revoked'); expect((db.query('SELECT count(*) AS n FROM member_public_user_slugs WHERE member_id = ? AND retired = 1').get(owner.id) as { n: number }).n).toBe(6); } finally { db.close(); }
    store.close();
    store = createMemberStore({ path, now: () => clock });
    for (const name of names.slice(0, -1)) {
      expect(store.handleAvailability(name, other.id).status).toBe('taken');
      expect(() => store.claimHandle(other.id, name)).toThrow('member ID already taken');
    }
    expect(store.claimHandle(other.id, 'othernew', 'historya')).toBe('othernew');
    const check = new Database(path);
    try { expect(check.query('SELECT member_id FROM member_public_user_slugs WHERE user_slug = ?').get('historya')).toEqual({ member_id: owner.id }); } finally { check.close(); }
    expect(store.handleAvailability('historya', owner.id).status).toBe('taken');
    expect(store.claimHandle(owner.id, 'historya')).toBe('historya');
    clock += 30 * 24 * 60 * 60 * 1000;
    expect(store.claimHandle(owner.id, 'historyh')).toBe('historyh');
    expect(() => store.claimHandle(other.id, 'historya')).toThrow('member ID already taken');
  } finally { store.close(); rmSync(dir, { recursive: true, force: true }); }
});

test('two store connections observe the updated cooldown after a change', () => {
  let clock = Date.parse('2026-01-01T00:00:00Z');
  const dir = mkdtempSync(join(tmpdir(), 'handle-concurrent-'));
  const path = join(dir, 'members.sqlite');
  const first = createMemberStore({ path, now: () => clock });
  const second = createMemberStore({ path, now: () => clock });
  try {
    const member = first.register({ sub: 'race-owner', email: 'race@example.test', emailVerified: true, name: 'Race' }, { consents: { privacy: 'v1', terms: 'v1' } });
    first.claimHandle(member.id, 'raceinitial');
    clock = Date.parse('2026-01-31T00:00:00Z');
    expect(first.claimHandle(member.id, 'racewinner')).toBe('racewinner');
    expect(() => second.claimHandle(member.id, 'raceloser')).toThrow('2026-03-02T00:00:00.000Z');
    expect(second.handleForMember(member.id)).toBe('racewinner');
    expect(second.handleAvailability('raceinitial').status).toBe('taken');
  } finally { first.close(); second.close(); rmSync(dir, { recursive: true, force: true }); }
});

test('simultaneous processes cannot both change the same confirmed handle', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'handle-race-'));
  const path = join(dir, 'members.sqlite');
  const store = createMemberStore({ path, now: () => Date.parse('2026-01-01T00:00:00Z') });
  const member = store.register({ sub: 'parallel', email: 'parallel@example.test', emailVerified: true, name: 'Parallel' }, { consents: { privacy: 'v1', terms: 'v1' } });
  store.claimHandle(member.id, 'parallelfirst');
  const source = `import { createMemberStore } from ${JSON.stringify(new URL('./member-store.ts', import.meta.url).href)};
    const store = createMemberStore({ path: process.env.DB_PATH, now: () => Date.parse('2026-01-31T00:00:00Z') });
    try { console.log(store.claimHandle(process.env.MEMBER_ID, process.env.NEW_HANDLE)); }
    catch (error) { console.log(error.message); } finally { store.close(); }`;
  try {
    const children = ['parallelone', 'paralleltwo'].map(handle => Bun.spawn([process.execPath, '-e', source], { env: { ...process.env, DB_PATH: path, MEMBER_ID: member.id, NEW_HANDLE: handle }, stdout: 'pipe', stderr: 'pipe' }));
    const results = await Promise.all(children.map(async child => ({ code: await child.exited, out: (await new Response(child.stdout).text()).trim(), err: await new Response(child.stderr).text() })));
    expect(results.map(result => result.code)).toEqual([0, 0]);
    expect(results.filter(result => /^parallel(one|two)$/.test(result.out))).toHaveLength(1);
    expect(results.filter(result => result.out.includes('2026-03-02T00:00:00.000Z'))).toHaveLength(1);
  } finally { store.close(); rmSync(dir, { recursive: true, force: true }); }
});

test('a corrupted handle change timestamp fails closed', () => {
  const dir = mkdtempSync(join(tmpdir(), 'handle-corrupt-'));
  const path = join(dir, 'members.sqlite');
  const store = createMemberStore({ path });
  try {
    const member = store.register({ sub: 'corrupt', email: 'corrupt@example.test', emailVerified: true, name: 'Corrupt' }, { consents: { privacy: 'v1', terms: 'v1' } });
    store.claimHandle(member.id, 'corruptone');
    const db = new Database(path);
    try { db.query('UPDATE member_handles SET changed_at = ? WHERE member_id = ?').run('not-a-date', member.id); } finally { db.close(); }
    expect(() => store.claimHandle(member.id, 'corrupttwo')).toThrow('invalid handle change timestamp');
    expect(store.handleForMember(member.id)).toBe('corruptone');
    const secondDb = new Database(path);
    try { secondDb.query('UPDATE member_handles SET changed_at = ? WHERE member_id = ?').run('', member.id); } finally { secondDb.close(); }
    expect(() => store.claimHandle(member.id, 'corrupttwo')).toThrow('invalid handle change timestamp');
  } finally { store.close(); rmSync(dir, { recursive: true, force: true }); }
});

test('migration restores the original confirmation time for existing handles', () => {
  const dir = mkdtempSync(join(tmpdir(), 'handle-upgrade-'));
  const path = join(dir, 'members.sqlite');
  let clock = Date.parse('2026-01-01T00:00:00Z');
  let store = createMemberStore({ path, now: () => clock });
  try {
    const member = store.register({ sub: 'upgrade', email: 'upgrade@example.test', emailVerified: true, name: 'Upgrade' }, { consents: { privacy: 'v1', terms: 'v1' } });
    store.claimHandle(member.id, 'upgradeone');
    store.close();
    const db = new Database(path);
    try { db.query('UPDATE member_handles SET changed_at = NULL WHERE member_id = ?').run(member.id); } finally { db.close(); }
    clock = Date.parse('2026-01-30T00:00:00Z');
    store = createMemberStore({ path, now: () => clock });
    expect(() => store.claimHandle(member.id, 'upgradetwo')).toThrow('2026-01-31T00:00:00.000Z');
    clock = Date.parse('2026-01-31T00:00:00Z');
    expect(store.claimHandle(member.id, 'upgradetwo')).toBe('upgradetwo');
  } finally { store.close(); rmSync(dir, { recursive: true, force: true }); }
});

test('migration does not impose a deployment cooldown without a recoverable confirmation time', () => {
  const dir = mkdtempSync(join(tmpdir(), 'handle-no-confirmation-'));
  const path = join(dir, 'members.sqlite');
  let clock = Date.parse('2026-01-01T00:00:00Z');
  let store = createMemberStore({ path, now: () => clock });
  try {
    const member = store.register({ sub: 'no-confirmation', email: 'no-confirmation@example.test', emailVerified: true, name: 'Owner' }, { consents: { privacy: 'v1', terms: 'v1' } });
    store.claimHandle(member.id, 'unknownone');
    store.close();
    const db = new Database(path);
    try { db.query('UPDATE member_handles SET changed_at = NULL WHERE member_id = ?').run(member.id); db.query('DELETE FROM member_file_spaces WHERE member_id = ?').run(member.id); } finally { db.close(); }
    clock = Date.parse('2026-02-01T00:00:00Z');
    store = createMemberStore({ path, now: () => clock });
    expect(store.claimHandle(member.id, 'unknowntwo')).toBe('unknowntwo');
  } finally { store.close(); rmSync(dir, { recursive: true, force: true }); }
});

test('reconfirming a canonical handle cannot retire a second configured slot label', () => {
  const store = createMemberStore({ path: ':memory:' });
  stores.push(store);
  const register = (sub: string) => store.register({
    sub, email: sub + '@example.test', emailVerified: true, name: sub,
  }, { consents: { privacy: 'v1', terms: 'v1' } });
  const owner = register('public-slot-owner');
  const other = register('public-slot-other');
  const slot = store.ensureNativeAppSlotForMember(owner.id)!;

  expect(store.claimHandle(owner.id, 'slotowner', 'firstfixture')).toBe('slotowner');
  expect(store.publicUserSlugForApp(slot.appSlug)).toBe('slotowner');
  expect(() => store.claimHandle(other.id, 'firstfixture')).toThrow('member ID already taken');

  expect(store.claimHandle(owner.id, 'slotowner', 'secondfixture')).toBe('slotowner');
  expect(store.claimHandle(other.id, 'secondfixture')).toBe('secondfixture');
  expect(store.memberForPublicUserSlug('slotowner')).toBe(owner.id);
  expect(store.memberForPublicUserSlug('secondfixture')).toBe(other.id);
});
